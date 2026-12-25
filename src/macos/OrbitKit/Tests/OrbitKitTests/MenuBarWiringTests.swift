import Foundation
import XCTest

/// Regression guards for the redesigned macOS Mission Control menu bar popover (Direction 1)
/// and Multi-Agent Orbit menu bar icon (Icon 4).
final class MenuBarWiringTests: XCTestCase {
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

    func testMissionControlPopoverOmitsSessionListAndWiresActions() throws {
        let content = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MenuBarContent.swift")

        XCTAssertFalse(content.contains("ForEach(model.menuSummary.items)"),
                       "MenuBarContent must not duplicate the session list in the tray")
        XCTAssertTrue(content.contains("OrbitL10n.Common.menuBarNeedYou")
                      && content.contains("OrbitL10n.Common.menuBarAllClear")
                      && content.contains("OrbitL10n.Common.running"),
                      "MenuBarContent must render the Need you / All clear and Running KPI tiles")
        XCTAssertTrue(content.contains("NeedsYouLogic.banner(waiting: model.needsYouSessions)"),
                      "Need you tile must jump to the oldest waiting session or owner item")
        XCTAssertTrue(content.contains("Text(\"Orbitd\")")
                      && content.contains("OrbitL10n.Common.openOrbitd") && content.contains("OrbitL10n.Macos.newSession")
                      && content.contains("OrbitL10n.Macos.searchSessions") && content.contains("OrbitL10n.Common.quitOrbitd"),
                      "MenuBarContent must expose the Orbitd brand title and core launch/quit actions")
        XCTAssertTrue(content.contains("OrbitL10n.Common.menuBarConnectThisMac")
                      && content.contains("OrbitL10n.Common.menuBarRestart")
                      && content.contains("OrbitL10n.Common.menuBarStop"),
                      "RunnerTraySection must expose context-aware local-Mac controls")
        XCTAssertTrue(content.contains("private enum MenuBarPalette"),
                      "Dynamic colors must stay hoisted as static constants in MenuBarPalette")
        XCTAssertFalse(content.contains("OrbitTokens.Palette.bgSunken")
                       || content.contains("OrbitTokens.Menu.border"),
                       "MenuBarContent must use translucent glass tokens rather than opaque web fills/borders")
    }

    func testMenuBarIconUsesMonochromeOrbitTerminalTemplateGlyph() throws {
        let icon = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/MenuBarIcon.swift")

        XCTAssertTrue(icon.contains("image.isTemplate = true"),
                      "MenuBarIcon must stay a monochrome template NSImage for light and dark menu bars")
        XCTAssertTrue(icon.contains("arc.addArc(") && icon.contains("satAngle") && icon.contains("CGPath(roundedRect:"),
                      "MenuBarIcon must draw the monochrome single-color orbital terminal mark")
        XCTAssertFalse(icon.contains("windingRule = .evenOdd"),
                       "Old robot-head cutout geometry should be replaced by the orbital mark")
    }

    func testOrbitAppHonorsThemeAndShowsMenuBarBadgeTitle() throws {
        let app = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/OrbitApp.swift")

        XCTAssertTrue(app.contains("MenuBarContent()\n                .environment(model)\n                .environment(\\.l10n, model.l10n)\n                .environment(\\.locale, Locale(identifier: model.resolvedUiLanguage.rawValue))\n                .preferredColorScheme(model.preferredColorScheme)"),
                      "MenuBarExtra content must honor model.preferredColorScheme")
        XCTAssertTrue(app.contains(".labelStyle(.titleAndIcon)"),
                      "MenuBarBadgeLabel must render the numeric count beside the menu-bar icon")
    }
}
