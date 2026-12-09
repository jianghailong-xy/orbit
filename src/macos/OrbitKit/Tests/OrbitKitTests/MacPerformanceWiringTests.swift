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
        XCTAssertFalse(mainView.contains("@State private var panelWidth: CGFloat"),
                       "MacPagePanel must derive clamped dockedSidebarWidth inside onGeometryChange instead of storing raw panelWidth")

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
}
