import Foundation
import XCTest
@testable import OrbitKit

/// Unit + source wiring tests for the unified macOS right-sidebar shell (`MacRightSidebar.swift`
/// and `MacRightSidebarLayout.swift`), covering Task, Project Sessions, Wiki Chat, Scheduled Chat,
/// and Drive Chat / File Details.
final class MacRightSidebarTests: XCTestCase {

    // MARK: - Pure layout rules

    func testChatPlacementDocksAt1200AndOverlaysBelow() {
        XCTAssertEqual(MacRightSidebarLayout.chatPlacement(windowWidth: 0), .docked,
                       "before first geometry read, default to docked to avoid a flash")
        XCTAssertEqual(MacRightSidebarLayout.chatPlacement(windowWidth: 1199), .overlay)
        XCTAssertEqual(MacRightSidebarLayout.chatPlacement(windowWidth: 1200), .docked)
        XCTAssertEqual(MacRightSidebarLayout.chatPlacement(windowWidth: 1440), .docked)
    }

    func testOverlayWidthClampsWithLeadingMargin() {
        XCTAssertEqual(MacRightSidebarLayout.overlayWidth(desired: 420, minWidth: 360, availableWidth: 0), 420)
        XCTAssertEqual(MacRightSidebarLayout.overlayWidth(desired: 420, minWidth: 360, availableWidth: 700), 420)
        XCTAssertEqual(MacRightSidebarLayout.overlayWidth(desired: 420, minWidth: 360, availableWidth: 430), 390)
        XCTAssertEqual(MacRightSidebarLayout.overlayWidth(desired: 420, minWidth: 360, availableWidth: 380), 360,
                       "never shrinks below minWidth")
    }

    func testChatDragRangeAndWidthResolution() {
        XCTAssertEqual(MacRightSidebarLayout.chatDragRange(availableWidth: 0), 320...640)
        XCTAssertEqual(MacRightSidebarLayout.chatDragRange(availableWidth: 1200), 320...600)
        XCTAssertEqual(MacRightSidebarLayout.chatDragRange(availableWidth: 500), 320...320)

        let range = 320.0...600.0
        XCTAssertEqual(MacRightSidebarLayout.chatWidth(stored: 0, defaultWidth: 400, range: range), 400)
        XCTAssertEqual(MacRightSidebarLayout.chatWidth(stored: 520, defaultWidth: 400, range: range), 520)
        XCTAssertEqual(MacRightSidebarLayout.chatWidth(stored: 900, defaultWidth: 400, range: range), 600)
        XCTAssertEqual(MacRightSidebarLayout.chatWidth(stored: 200, defaultWidth: 400, range: range), 320)
    }

    func testTaskDragRangeAndDockedWidthResolution() {
        XCTAssertEqual(MacRightSidebarLayout.taskDragRange(availableDetailWidth: 0), 360...640)
        XCTAssertEqual(MacRightSidebarLayout.taskDragRange(availableDetailWidth: 720), 360...360)
        XCTAssertEqual(MacRightSidebarLayout.taskDragRange(availableDetailWidth: 860), 360...500)
        XCTAssertEqual(MacRightSidebarLayout.taskDragRange(availableDetailWidth: 1200), 360...640)

        XCTAssertNil(MacRightSidebarLayout.taskDockedWidth(stored: 480, autoWidth: nil, availableDetailWidth: 700))
        XCTAssertEqual(MacRightSidebarLayout.taskDockedWidth(stored: 0, autoWidth: 380, availableDetailWidth: 920), 380)
        XCTAssertEqual(MacRightSidebarLayout.taskDockedWidth(stored: 520, autoWidth: 380, availableDetailWidth: 920), 520)
        XCTAssertEqual(MacRightSidebarLayout.taskDockedWidth(stored: 620, autoWidth: 380, availableDetailWidth: 860), 500,
                       "clamps user-dragged width so conversation keeps macMinConversationWidth")
    }

    // MARK: - Source wiring guards

    private func appSource(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp")
                .appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw NSError(domain: "MacRightSidebarTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "Missing OrbitApp/\(relative)"])
    }

    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    func testAllMacRightSidebarsUseSharedMacRightSidebarShell() throws {
        let sidebar = code(try appSource("Views/MacRightSidebar.swift"))
        XCTAssertTrue(sidebar.contains("struct MacPanelSurface: View"))
        XCTAssertTrue(sidebar.contains("struct MacFloatingPanelSurface: View"))
        XCTAssertTrue(sidebar.contains("struct PanelGapDivider: View"))
        XCTAssertTrue(sidebar.contains("struct MacRightSidebarDocked<Content: View>: View"))
        XCTAssertTrue(sidebar.contains("struct MacRightSidebarOverlay<Content: View>: View"))

        let main = code(try appSource("Views/MainView.swift"))
        let panel = try slice(main, from: "struct MacPagePanel: View {", to: "private var showsDetail: Bool")
        XCTAssertFalse(panel.contains("fixedDetail"), "Drive must use MacRightSidebarDocked instead of fixedDetail")
        XCTAssertFalse(panel.contains("private func panelSurface("), "MainView must use shared MacPanelSurface")
        XCTAssertFalse(panel.contains("private var floatingPanelSurface:"), "MainView must use shared MacFloatingPanelSurface")

        // Task right sidebar: drag-resizable docked + floating overlay fallback
        XCTAssertTrue(panel.contains("MacRightSidebarDocked(sizing: .resizable(width: taskSidebarWidthBinding, range: taskSidebarRange)"))
        XCTAssertTrue(panel.contains("TaskOverPagePanel(docked: true, hereSessionID: model.selectedAgentSessionID)"))
        // The overlay is the web's full task panel, not the compact card (owner ruling 2026-12-04 H, J).
        XCTAssertTrue(panel.contains("MacRightSidebarOverlay(width: taskPanelWidth, radius: panelRadius,"))

        // Project Sessions right sidebar: drag-resizable docked + floating overlay fallback
        XCTAssertTrue(panel.contains("MacRightSidebarDocked(sizing: .resizable(width: projectColWidthBinding, range: projectColRange)"))
        XCTAssertTrue(panel.contains("SessionProjectPage(address: address, rowNavigation: .selection)"))

        // Wiki Chat right sidebar: drag-resizable docked + floating overlay fallback
        XCTAssertTrue(panel.contains("MacRightSidebarDocked(sizing: .resizable(width: wikiChatWidthBinding, range: wikiChatRange)"))
        XCTAssertTrue(panel.contains("WikiChatPanel(chat: open.chat, scope: open.space.id, compact: false)"))

        // Scheduled Chat right sidebar: drag-resizable docked + floating overlay fallback
        XCTAssertTrue(panel.contains("MacRightSidebarDocked(sizing: .resizable(width: scheduledChatWidthBinding, range: 400...480)"))
        XCTAssertTrue(panel.contains("WikiChatPanel(chat: chat, scope: ScheduledChatLogic.scope, compact: false)"))

        // Drive Chat right sidebar (a file's details are in the viewer, never a column): docked + floating overlay fallback
        XCTAssertTrue(panel.contains("MacRightSidebarDocked(sizing: .resizable(width: driveChatWidthBinding, range: driveChatRange)"))
        XCTAssertFalse(panel.contains("MacRightSidebarDocked(sizing: .fixed("))
        XCTAssertTrue(panel.contains("WikiChatPanel(chat: chat, scope: DriveChatLogic.scope, compact: false)"))

        // Neither WikiChatHost (macOS branch) nor ScheduledChatColumn (macOS) uses SwiftUI .inspector anymore.
        let wikiViews = code(try appSource("Views/WikiChatViews.swift"))
        let wikiMacBranch = try slice(wikiViews, from: "private func presented<Page: View>", to: "extension View {")
        let macOnlyWiki = try slice(wikiMacBranch, from: "#else", to: "#endif")
        XCTAssertFalse(macOnlyWiki.contains(".inspector("), "macOS Wiki chat must use MacRightSidebar, not .inspector")

        let schedViews = code(try appSource("Views/ScheduledChatViews.swift"))
        let schedMac = try slice(schedViews, from: "private struct ScheduledChatColumn: ViewModifier", to: "#else")
        XCTAssertFalse(schedMac.contains(".inspector("), "macOS Scheduled chat must use MacRightSidebar, not .inspector")
        XCTAssertFalse(schedMac.contains(".overlay(alignment: .trailing)"), "macOS Scheduled chat must not hand-roll its own overlay")
    }

    func testAssistantDocksWhileThePageBesideItStaysUsable() {
        func placed(window: Double, page: Double) -> MacRightSidebarLayout.Placement {
            MacRightSidebarLayout.assistantPlacement(windowWidth: window, pageWidth: page, width: MacRightSidebarLayout.assistantWidth)
        }
        XCTAssertEqual(placed(window: 1512, page: 920), .docked)
        XCTAssertEqual(placed(window: 1280, page: 859), .overlay)
        XCTAssertEqual(placed(window: 1280, page: 860), .docked)
        XCTAssertEqual(placed(window: 1100, page: 1000), .overlay)
        XCTAssertEqual(placed(window: 1512, page: 0), .docked)
    }
}
