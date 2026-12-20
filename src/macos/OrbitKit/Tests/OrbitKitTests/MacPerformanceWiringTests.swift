import Foundation
import XCTest

/// Regression guards for macOS transcript, Markdown, and window-chrome performance fixes.
final class MacPerformanceWiringTests: XCTestCase {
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

    func testConsoleEnvironmentHostsConformToEquatable() throws {
        let translation = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/TranslationViews.swift")
        XCTAssertTrue(translation.contains("struct TranslationActions: Equatable"))
        let bubbles = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/MessageBubbles.swift")
        XCTAssertTrue(bubbles.contains("struct NotSentActions: Equatable"))
        let ownerRequests = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/OwnerRequestViews.swift")
        XCTAssertTrue(ownerRequests.contains("struct ResolutionTurnsHost: Equatable"))
        let jobs = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/JobCardView.swift")
        XCTAssertTrue(jobs.contains("struct JobCardHost: Equatable"))
        let subagent = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/SubagentCardEndViews.swift")
        XCTAssertTrue(subagent.contains("var subagentStopAction: EquatableAction<String>? {"))
    }

    func testMarkdownCachesInlineRenderAndGatesProseChipUnderlay() throws {
        let markdown = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MarkdownView.swift")
        XCTAssertTrue(markdown.contains("orbitRenderBlockCache"))
        XCTAssertTrue(markdown.contains("inlineMarkdownCache"))
        XCTAssertTrue(markdown.contains(".proseChipped(active: rendered.hasChips)"))
        let link = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/LinkDetection.swift")
        XCTAssertTrue(link.contains("text.range(of: \"http://\""),
                      "LinkDetection must skip NSDataDetector when no http(s):// substring exists")
    }

    func testMacTranscriptAvoidsMaskAndUnusedStickyHeaderWork() throws {
        let composer = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
        XCTAssertTrue(composer.contains("overlay(alignment: .bottom)"),
                      "macOS fadesIntoComposerBand uses a bottom gradient overlay instead of full-view .mask")
        let platform = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Platform.swift")
        XCTAssertTrue(platform.contains("private weak var configuredWindow: NSWindow?"))
        XCTAssertTrue(platform.contains("private weak var cachedTable: NSTableView?"))
        let main = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift")
        XCTAssertTrue(main.contains(".environment(\\.liveRowCues, model.windowVisible)"))
    }

    func testMacAnimationsUseCoreAnimationAndDynamicColorsPreconvertNSColor() throws {
        let platform = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Platform.swift")
        XCTAssertTrue(platform.contains("let lightColor = NSColor(light)")
                      && platform.contains("let darkColor = NSColor(dark)"),
                      "Color(light:dark:) must convert NSColor once at init instead of inside the dynamic provider")
        XCTAssertFalse(platform.contains("appearance.bestMatch(from: [.aqua, .darkAqua])"),
                       "Color(light:dark:) must switch on appearance.name instead of allocating a bestMatch array per resolve")
        XCTAssertTrue(platform.contains("static let orbitSurface = Color(")
                      && platform.contains("static let floatingDiscSurface = Color("),
                      "orbitSurface and floatingDiscSurface must be static let constants")

        let agents = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift")
        XCTAssertTrue(agents.contains("MacSpinnerLayerView(color: color, period: period, size: size)")
                      && agents.contains("MacBreathingSymbolView(systemImage: systemImage, period: period, trough: trough)"),
                      "macOS SpinnerGlyph and BreathingGlyph must use GPU-composited CoreAnimation instead of 30Hz TimelineView")

        let badge = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionCreatedTasksBadge.swift")
        XCTAssertTrue(badge.contains("MacRingFlowLayerView("),
                      "macOS SessionCreatedTasksRing must animate its flow arc with CoreAnimation instead of TimelineView")

        let driveSync = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/DriveSyncCardView.swift")
        XCTAssertTrue(driveSync.contains("MacIndeterminateBarView("),
                      "macOS DriveSyncCardView indeterminate bar must animate with CoreAnimation instead of TimelineView")
    }

    func testMenuBarBadgeIsolationGuardedSnapshotWritesAndCachedKeychainReads() throws {
        let app = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/OrbitApp.swift")
        XCTAssertFalse(app.contains("model.menuSummary.badge"),
                       "OrbitApp.body must not read model.menuSummary directly; isolate badge in MenuBarBadgeLabel")
        XCTAssertTrue(app.contains("MenuBarBadgeLabel(model: model)")
                      && app.contains("model.menuBarBadge"),
                      "MenuBarExtra label must read isolated model.menuBarBadge")

        let model = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        XCTAssertTrue(model.contains("var menuBarBadge: String? = nil"))
        XCTAssertTrue(model.contains("if nextNeedsYou != needsYouSessions { needsYouSessions = nextNeedsYou }")
                      && model.contains("if nextCoordinators != projectCoordinators { projectCoordinators = nextCoordinators }"),
                      "adoptOpenList must guard derived @Observable assignments with != checks")

        let tokenStore = try repoSource("src/macos/OrbitKit/Sources/OrbitKit/Auth/TokenStore.swift")
        XCTAssertTrue(tokenStore.contains("private var cachedTokens: [String: String]")
                      && tokenStore.contains("cachedTokens.removeValue(forKey: key)"),
                      "KeychainTokenStore must cache non-nil reads and invalidate on writes for TokenNotStoredError read-back")
    }

    func testMainViewSessionIsolationResizeChurnAndTranscriptCaches() throws {
        let mainView = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift")
        XCTAssertTrue(mainView.contains("TaskSidebarSyncObserver(roomy: taskSidebarRoomy)"),
                      "MainView.body must isolate task-sidebar session observation in TaskSidebarSyncObserver")
        XCTAssertTrue(mainView.contains("@State private var dockedSidebarWidth: Double? = nil")
                      && mainView.contains(".onGeometryChange(for: TaskSidebarGeometry.self)")
                      && mainView.contains("if dockedSidebarWidth != geometry.autoWidth {\n            dockedSidebarWidth = geometry.autoWidth"),
                      "MacPagePanel must derive clamped dockedSidebarWidth inside onGeometryChange and write it only when it changes")
        XCTAssertFalse(mainView.contains("let availableDetailWidth = Double(panelWidth"),
                       "MacPagePanel must not derive the docked sidebar from a raw stored panel width")

        let appModel = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        XCTAssertTrue(appModel.contains("@ObservationIgnored private var macProjectColumnDetailWidth: Double?")
                      && appModel.contains("private var macProjectColumnCrowds = false"),
                      "AppModel must keep raw resize widths @ObservationIgnored and publish only the boolean crowds transition")

        let agentsView = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift")
        XCTAssertFalse(agentsView.contains("@State private var detailWidth: CGFloat"),
                       "AgentConsoleDetail must not churn @State detailWidth on every resize pixel when no overlay is open")

        let consoleModel = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        XCTAssertTrue(consoleModel.contains("private var structuralStateRevision = 0")
                      && consoleModel.contains("private var subagentWakesCache:")
                      && consoleModel.contains("private var jobWakesCache:")
                      && consoleModel.contains("private var resolutionTurnsCache:")
                      && consoleModel.contains("private var exchangeUpstreamCache:"),
                      "ConsoleModel must cache transcript wakes, resolution turns, and exchange upstream per structural revision")

        let subagentEnd = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/SubagentCardEndViews.swift")
        XCTAssertTrue(subagentEnd.contains("struct SubagentQueuedWakes: Equatable"),
                      "SubagentQueuedWakes environment value must conform to Equatable")

        let exchangeFold = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/OrbitExchangeFoldView.swift")
        XCTAssertTrue(exchangeFold.contains("let lookup: () -> ExchangeTreeLookup"),
                      "OrbitExchangeFoldView must evaluate ExchangeTreeLookup lazily only when expanded")

        let driveLogic = try repoSource("src/macos/OrbitKit/Sources/OrbitKit/App/DriveLogic.swift")
        XCTAssertFalse(driveLogic.contains("DateFormatter()"),
                       "DriveLogic must reuse RelativeTime.formatDate instead of allocating DateFormatter per row")
    }

    func testRound7StartupAndSteadyStateIsolation() throws {
        let relativeTime = try repoSource("src/macos/OrbitKit/Sources/OrbitKit/App/RelativeTime.swift")
        XCTAssertTrue(relativeTime.contains("parseASCIIISO8601"),
                      "RelativeTime.parse must use fast pure-Swift ASCII ISO-8601 parsing before ICU fallback")

        let shareHandoff = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/ShareHandoff.swift")
        XCTAssertTrue(shareHandoff.contains("Task.detached(priority: .utility)")
                      && shareHandoff.contains("shareSnapshotTask?.cancel()"),
                      "writeShareSnapshot must coalesce and encode/save off the main actor")

        let appModel = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        XCTAssertTrue(appModel.contains("ObservedSessionCell")
                      && appModel.contains("observedSessionCell(for: id)")
                      && appModel.contains("private(set) var openProjectSessions: [Session] = []"),
                      "AppModel must isolate per-session observation and project-affiliated sessions")
        XCTAssertTrue(appModel.contains("verifyKeychainTokenOffMain(for: url)")
                      && appModel.contains("signedInKey"),
                      "AppModel.init must avoid blocking startup on synchronous Keychain reads on warm launches")

        let agentsModel = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/AgentsModel.swift")
        XCTAssertTrue(agentsModel.contains("private(set) var allProjectSessions: [Session] = []"),
                      "AgentsModel must expose project-only allProjectSessions for workspace list grouping")

        let agentsView = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift")
        XCTAssertTrue(agentsView.contains("accountSessions: app.openProjectSessions, allSessions: agents.allProjectSessions"),
                      "AgentPanes.listInputs must observe project-affiliated sessions rather than all account sessions")

        let toolCards = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ToolCards.swift")
        XCTAssertTrue(toolCards.contains("struct StepsRowView: View, Equatable")
                      && toolCards.contains("private struct ToolCardDetailView: View"),
                      "StepsRowView must conform to Equatable (computing summary in body) and ToolCardView must extract ToolCardDetailView")

        let consoleView = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        XCTAssertTrue(consoleView.contains("consoleID: ObjectIdentifier(console)")
                      && consoleView.contains(".equatable()"),
                      "ConsoleView must apply .equatable() to StepsRowView")
    }

    func testRound8WikiScrollTooltipTrackingAndViewTypeIsolation() throws {
        let wikiReading = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MacWikiReadingViews.swift")
        XCTAssertTrue(wikiReading.contains("private final class MacWikiHeadingTops")
                      && wikiReading.contains("@State private var headingTops = MacWikiHeadingTops()"),
                      "MacWikiDocPage must store scroll heading geometry in a non-observed class rather than @State")
        XCTAssertFalse(wikiReading.contains("@State private var headingTops: [String: CGFloat]"),
                       "MacWikiDocPage must not mutate @State headingTops on every scroll pixel")

        let wikiHome = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MacWikiHomePage.swift")
        XCTAssertFalse(wikiHome.contains("@State private var contentWidth: CGFloat"),
                       "MacWikiHomePage must publish only boolean twoColumns from onGeometryChange")

        let tooltip = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/OrbitTooltip.swift")
        XCTAssertTrue(tooltip.contains("private func syncTrackingArea()")
                      && tooltip.contains("guard trackingArea == nil else { return }")
                      && tooltip.contains("func isTracking(_ anchor: NSView) -> Bool"),
                      "OrbitTooltipTrackerView must install .inVisibleRect tracking area once and guard inactive updates")

        let composer = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
        XCTAssertTrue(composer.contains("private struct MacComposerModeMenuView: View"),
                      "ComposerView must isolate its macOS mode menu into a standalone view struct")

        let worktree = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeBar.swift")
        XCTAssertTrue(worktree.contains("private struct WorktreeSharedFolderNudgeView: View"),
                      "WorktreeBar must isolate its shared-folder nudge into a standalone view struct")
    }

    func testRound9LinkDetectionAndRunnerPageDateFormatters() throws {
        let link = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/LinkDetection.swift")
        XCTAssertTrue(link.contains("NSRegularExpression("),
                      "LinkDetection must use a precompiled NSRegularExpression instead of NSDataDetector")
        XCTAssertFalse(link.contains("NSDataDetector("),
                       "LinkDetection must not construct NSDataDetector (which runs liblangid on Main Thread)")

        let runnerFormat = try repoSource("src/macos/OrbitKit/Sources/OrbitKit/App/RunnerPageFormat.swift")
        XCTAssertFalse(runnerFormat.contains("DateFormatter()"),
                       "RunnerPageFormat must reuse RelativeTime.formatDate instead of allocating DateFormatter per call")
        XCTAssertTrue(runnerFormat.contains("RelativeTime.formatDate("),
                      "RunnerPageFormat must format dates through RelativeTime.formatDate")

        let platform = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Platform.swift")
        XCTAssertTrue(platform.contains("apply()\n            if cachedTable == nil, window != nil"),
                      "TableHighlightRemover must configure selectionHighlightStyle synchronously in viewDidMoveToWindow before falling back to async")
    }

    func testRound11SessionListRowTypeErasureAndConsoleRegistryIsolation() throws {
        let row = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionListRow.swift")
        XCTAssertTrue(row.contains("struct SessionListRow<Content: View>: View"),
                      "SessionListRow must erase its lazy Menu type to AnyView instead of parameterizing on Menu")
        XCTAssertTrue(row.contains("private struct MacSessionRowHighlight: ViewModifier"),
                      "MacSessionRowHighlight must be non-generic over MenuContent")
        XCTAssertTrue(row.contains("private struct LazyContextMenu: View"),
                      "LazyContextMenu must be non-generic over Content")

        let registry = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/ConsoleRegistry.swift")
        XCTAssertTrue(registry.contains("@ObservationIgnored private var models: [String: ConsoleModel]")
                      && registry.contains("fileprivate final class ObservedConsoleCell")
                      && registry.contains("func preloadOffMain(_ sessionID: String) async")
                      && registry.contains("preloadGeneration == generation"),
                      "ConsoleRegistry must isolate peek observation per session and guard off-main transcript preloading")

        let appModel = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        XCTAssertTrue(appModel.contains("await registry.preloadOffMain(preloadedID)")
                      && appModel.contains("self.adoptLaunchSnapshot(snapshot, deferProvisionalSession: true)"),
                      "AppModel.restoreLaunchSnapshot must adopt sidebar rows before pre-decoding the provisional transcript off-main")

        let tokenStore = try repoSource("src/macos/OrbitKit/Sources/OrbitKit/Auth/TokenStore.swift")
        XCTAssertTrue(tokenStore.contains("private static let ioQueue = DispatchQueue")
                      && tokenStore.contains("public func tokenAsync(for serverURL: URL) async -> String?"),
                      "KeychainTokenStore must single-flight cold reads on a dedicated DispatchQueue instead of blocking the cooperative pool")
    }

    func testRound12RowFastPathCoalescedSidebarOffMainFocusAndBilingualMemo() throws {
        let appModel = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        XCTAssertTrue(appModel.contains("pendingSingleRowReplacement")
                      && appModel.contains("lastSnapshot = nil\n        pendingSingleRowReplacement = (old, row)"),
                      "AppModel.applySessionRow must patch sessionsByID/observedSessionCells in O(1) without CoW array duplication")

        let agentsModel = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/AgentsModel.swift")
        XCTAssertTrue(agentsModel.contains("skipProjectFilterOnNextAllSessionsWrite")
                      && agentsModel.contains("scheduleCoalescedOpenRowFlush(for: q.agentID)"),
                      "AgentsModel.applyOpenRow must skip redundant project filtering and coalesce sidebar regrouping")

        let registry = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/ConsoleRegistry.swift")
        XCTAssertTrue(registry.contains("inFlightPreloads")
                      && registry.contains("focusHydrateTask")
                      && registry.contains("await self.preloadOffMain(sessionID)"),
                      "ConsoleRegistry.focus must hydrate cold sessions off-main with deduplicated in-flight preloads")

        let consoleView = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        XCTAssertTrue(consoleView.contains("await registry.preloadOffMain(sessionID)"),
                      "ConsoleView.task must preload cold transcripts off-main before calling registry.model")

        let translation = try repoSource("src/macos/OrbitKit/Sources/OrbitKit/Models/Translation.swift")
        XCTAssertTrue(translation.contains("BilingualPairsCache")
                      && translation.contains("cachedBilingualPairs(translated, text)"),
                      "SessionTranslation.replyPairs and replyEnglish must share a bounded two-generation cache")
    }

    func testMenuBarRunnerRefreshUsesBoundedTailAndOffMainDiskIO() throws {
        let kitRunner = try repoSource("src/macos/OrbitKit/Sources/OrbitKit/App/RunnerControl.swift")
        XCTAssertTrue(kitRunner.contains("handle.seekToEnd()")
                      && kitRunner.contains("handle.seek(toOffset: offset)"),
                      "RunnerEnvironment.readLogTail must seek from EOF instead of reading the full unrotated runner.log")
        XCTAssertFalse(kitRunner.contains("Data(contentsOf: paths.logFile)"),
                       "RunnerEnvironment.readLogTail must not load the entire runner.log into memory")

        let appRunner = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/RunnerControl.swift")
        XCTAssertTrue(appRunner.contains("private(set) var serviceInstalled: Bool"),
                      "RunnerControl.serviceInstalled must be cached rather than calling FileManager.fileExists in SwiftUI body")
        XCTAssertTrue(appRunner.contains("func refreshTrayStatus() async")
                      && appRunner.contains("includeLogsAndProxy: false")
                      && appRunner.contains("readLocalSnapshot("),
                      "RunnerControl must offer a lightweight off-main refreshTrayStatus that skips runner.log and server calls")

        let menuBar = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MenuBarContent.swift")
        XCTAssertTrue(menuBar.contains(".task { await control.refreshTrayStatus() }"),
                      "MenuBarContent must call refreshTrayStatus() instead of full refresh() when opening the popover")
        XCTAssertFalse(menuBar.contains(".task { await control.refresh() }"),
                       "MenuBarContent must not trigger full log/server refresh on popover open")
    }

    func testRound13NoBlockingHostNameGuardedSnapshotsAndTextCaches() throws {
        let runnerControl = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/RunnerControl.swift")
        XCTAssertFalse(runnerControl.contains("ProcessInfo.processInfo.hostName"),
                       "RunnerControl.init must never call ProcessInfo.processInfo.hostName (triggers blocking NSHost reverse-DNS/mDNS hang on launch)")
        XCTAssertFalse(runnerControl.contains("Host.current()"),
                       "RunnerControl.init must avoid Host.current() on launch")
        XCTAssertTrue(runnerControl.contains("gethostname(")
                      && runnerControl.contains("SCDynamicStoreCopyComputerName("),
                      "RunnerControl.init must read BSD hostname via gethostname(2) and computer name via SystemConfiguration")

        let consoleModel = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        XCTAssertTrue(consoleModel.contains("if serverStatus != session.effectiveRunStatus { serverStatus = session.effectiveRunStatus }")
                      && consoleModel.contains("if serverCapabilities != session.capabilities { serverCapabilities = session.capabilities }")
                      && consoleModel.contains("if permissionMode != resolvedMode { permissionMode = resolvedMode }"),
                      "ConsoleModel.adoptServerSnapshot and adoptPermissionMode must guard @Observable writes with != checks")

        let link = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/LinkDetection.swift")
        XCTAssertTrue(link.contains("guard mayContainScheme(attributed) else { return attributed }"),
                      "LinkDetection.linkifying must short-circuit without String(attributed.characters) when no :// scheme exists")

        let markdown = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MarkdownView.swift")
        XCTAssertTrue(markdown.contains("orbitRenderBlockPreviousCache")
                      && markdown.contains("markdownBlockPreviousCache")
                      && markdown.contains("inlineMarkdownPreviousCache")
                      && markdown.contains("InlineMarkdownAttributedCache"),
                      "MarkdownView caches must use two-generation rotation and cache inlineMarkdownAttributed")

        let selectable = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/SelectableText.swift")
        XCTAssertTrue(selectable.contains("let attributed = seg.markdown ? inlineMarkdownAttributed(seg.text) : AttributedString(seg.text)"),
                      "macOS SelectableText.append must reuse the cached inlineMarkdownAttributed parser")

        let grouping = try repoSource("src/macos/OrbitKit/Sources/OrbitKit/App/SessionProjectGrouping.swift")
        XCTAssertTrue(grouping.contains("watching: watching, folderOf: filedIn)")
                      && !grouping.contains("settingFolder(")
                      && grouping.contains("let summaryByID = Dictionary("),
                      "SessionProjectGrouping must file members by their coordinator's folder without copying them, and look up project summaries in O(1)")

        let row = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionListRow.swift")
        XCTAssertTrue(row.contains("let sessionStorageKey: String")
                      && row.contains("let projectStorageKey: String?"),
                      "MacSessionRowHighlight must pre-resolve PublicID storage keys at init")

        let share = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/ShareHandoff.swift")
        XCTAssertTrue(share.contains("if launching {\n            Task.detached(priority: .utility)"),
                      "noticeSharedItems(launching: true) must run App Group inbox sweep off the main thread")
    }

    func testRound14KeychainCacheLockNeverHeldAcrossIPCAndAppModelGuards() throws {
        let tokenStore = try repoSource("src/macos/OrbitKit/Sources/OrbitKit/Auth/TokenStore.swift")
        XCTAssertTrue(tokenStore.contains("private let cacheLock = NSLock()")
                      && tokenStore.contains("private var tokenGenerations: [String: UInt64]")
                      && tokenStore.contains("storeTokenLookupResult(key: key, generation: lookup.generation, status: status, value: value)")
                      && tokenStore.contains("Self.ioQueue.async"),
                      "KeychainTokenStore must keep cacheLock strictly around in-memory cache/generation state and never hold it across SecItemCopyMatching")

        let appModel = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        XCTAssertTrue(appModel.contains("@ObservationIgnored private var avatarImageKey: String?")
                      && appModel.contains("if taskOverPageID != id { taskOverPageID = id }")
                      && appModel.contains("token: { [tokenStore] in await tokenStore.tokenAsync(for: baseURL) }"),
                      "AppModel must keep avatarImageKey @ObservationIgnored, guard taskOverPageID writes, and read control-stream tokens via tokenAsync")

        let controlStream = try repoSource("src/macos/OrbitKit/Sources/OrbitKit/Realtime/ControlStream.swift")
        let eventStream = try repoSource("src/macos/OrbitKit/Sources/OrbitKit/Realtime/EventStream.swift")
        XCTAssertTrue(controlStream.contains("if let t = await token()")
                      && eventStream.contains("if let t = await token()"),
                      "SSE stream transports must fetch auth tokens asynchronously so cooperative pool threads never block in SecItemCopyMatching")

        let consoleModel = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        XCTAssertFalse(consoleModel.contains("URLSessionEventStream(baseURL: baseURL, token: { tokenStore.token(for: baseURL) })"),
                       "ConsoleModel must pass tokenAsync to URLSessionEventStream instead of synchronous token(for:)")
    }

    func testRound15OffMainAvatarDecodeAndSymbolGlyphCache() throws {
        let appModel = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        XCTAssertTrue(appModel.contains("DecodedPlatformImage(image: PlatformImage(data: data))"),
                      "AppModel.refreshAvatar must decode avatar image bytes off the main actor")

        let selectable = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/SelectableText.swift")
        XCTAssertTrue(selectable.contains("private final class MacSymbolGlyphCache")
                      && selectable.contains("MacSymbolGlyphCache.shared.glyph("),
                      "SelectableText.symbolAttachment must cache configured SF Symbol NSImage glyphs")
    }
}
