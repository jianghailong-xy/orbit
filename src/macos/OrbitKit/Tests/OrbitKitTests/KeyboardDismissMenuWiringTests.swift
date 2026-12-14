import Foundation
import XCTest

/// SwiftUI / UIKit don't run on Linux, so these hold the iOS keyboard-dismiss guard to the source:
/// tapping a primary-action `Menu` (`+`, model picker, guest attach) or an anchored composer
/// popover (`modeMenu`) while the keyboard is up must not trigger `KeyboardDismissInstaller`'s
/// `resignFirstResponder`, or the keyboard collapses out from under the opening menu and strands
/// it mid-screen.
final class KeyboardDismissMenuWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "OrbitApp/Sources/OrbitApp/\(path) wasn't found above this test."
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp")
                .appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    func testShouldReceiveSkipsPrimaryActionMenusAndKeepOpenRegions() throws {
        let platform = code(try source("Platform.swift"))
        let shouldReceive = try slice(platform,
                                      from: "func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {",
                                      to: "\n        }")
        let recordRange = try XCTUnwrap(shouldReceive.range(of: "SearchCloseTap.record(touch)"))
        let menuRange = try XCTUnwrap(shouldReceive.range(of: "control.showsMenuAsPrimaryAction"))
        let regionRange = try XCTUnwrap(shouldReceive.range(of: "KeyboardKeepOpenRegion.contains(touch)"))
        XCTAssertLessThan(recordRange.lowerBound, menuRange.lowerBound,
                          "SearchCloseTap must still observe every tap before any early return")
        XCTAssertLessThan(menuRange.lowerBound, regionRange.lowerBound)
    }

    func testKeepOpenRegionGuardsVisibilityAndPresentationHierarchy() throws {
        let platform = code(try source("Platform.swift"))
        let region = try slice(platform,
                               from: "private enum KeyboardKeepOpenRegion {",
                               to: "private struct KeyboardKeepOpenInstaller")
        XCTAssertTrue(region.contains("region.window === touchWindow"))
        XCTAssertTrue(region.contains("isVisible(region)"))
        XCTAssertTrue(region.contains("region.bounds.contains(touch.location(in: region))"))
        XCTAssertTrue(region.contains("nearestControllerView(of: region)"))
        XCTAssertTrue(region.contains("!touchView.isDescendant(of: hostView)"))
    }

    func testComposerToolbarMenusAndModePopoverOptOutOfKeyboardDismiss() throws {
        let composer = code(try source("Views/ComposerView.swift"))
        let modeMenu = try slice(composer, from: "private var modeMenu: some View {", to: "\n    }")
        XCTAssertTrue(modeMenu.contains(".keepsKeyboardOpen()"))

        let modelMenu = try slice(composer, from: ".menuOrder(.fixed)\n        .footerMenuChrome()",
                                  to: ".accessibilityLabel(chipAccessibilityLabel)")
        XCTAssertTrue(modelMenu.contains(".keepsKeyboardOpen()"))

        let addMenu = try slice(composer, from: "private var addMenu: some View {", to: "\n    }")
        XCTAssertTrue(addMenu.contains(".keepsKeyboardOpen()"))
        XCTAssertTrue(addMenu.contains(".popover(isPresented: $showAddMenu, attachmentAnchor: .rect(.bounds), arrowEdge: .bottom)"))
        XCTAssertTrue(addMenu.contains(".presentationCompactAdaptation(.popover)"))
    }

    /// The `@` card shows only while the composer is editing, so a tap that lowered the keyboard
    /// took the card away before its row could be picked.
    func testMentionMenuOptsOutOfKeyboardDismiss() throws {
        let menu = code(try source("Views/ComposerRefMenuView.swift"))
        let body = try slice(menu, from: "var body: some View {", to: "private var header: some View {")
        XCTAssertTrue(body.contains(".keepsKeyboardOpen()"))
    }

    func testAddMenuPopoverDefersModalPickersUntilDismissed() throws {
        let composer = code(try source("Views/ComposerView.swift"))
        let popover = try slice(composer, from: "private var addMenuPopover: some View {", to: "private func addMenuRowButton")
        XCTAssertTrue(popover.contains(".onDisappear"))
        XCTAssertTrue(popover.contains("pendingAddMenuAction"))
        let trigger = try slice(composer, from: "private func triggerAddMenuAction", to: "#endif")
        XCTAssertTrue(trigger.contains("case .file, .image, .drive:"))
        XCTAssertTrue(trigger.contains("pendingAddMenuAction = kind"))
    }
}
