import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Verifies the macOS composer's `PlanUsageIndicator` has a full clickable pill target (not just the
/// 4pt progress bar pixels) and opens its anchored `NSPopover` on click, including when clicking
/// directly over the bar or the padding around it.
@MainActor
final class PlanUsageIndicatorClickTests: XCTestCase {

    private func sampleUsage() throws -> PlanUsageSnapshot {
        let json = """
        {"provider": "antigravity", "buckets": [
          {"id": "gemini-weekly", "window": "weekly", "remainingFraction": 0.57, "resetTime": "2026-12-16T01:45:00Z"},
          {"id": "gemini-5h", "window": "5h", "remainingFraction": 0.88, "resetTime": "2026-12-10T06:45:00Z"}]}
        """
        return try JSONDecoder().decode(PlanUsageSnapshot.self, from: Data(json.utf8))
    }

    private func sendClick(in window: NSWindow, at windowPoint: NSPoint) throws {
        let down = try XCTUnwrap(NSEvent.mouseEvent(
            with: .leftMouseDown,
            location: windowPoint,
            modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber,
            context: nil,
            eventNumber: 1,
            clickCount: 1,
            pressure: 1.0
        ))
        let up = try XCTUnwrap(NSEvent.mouseEvent(
            with: .leftMouseUp,
            location: windowPoint,
            modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime + 0.02,
            windowNumber: window.windowNumber,
            context: nil,
            eventNumber: 2,
            clickCount: 1,
            pressure: 0.0
        ))
        window.sendEvent(down)
        window.sendEvent(up)
    }

    func testClickingProgressBarAreaOpensPlanUsagePopover() throws {
        _ = NSApplication.shared
        let usage = try sampleUsage()
        let plan = FooterPlanUsage(
            usage: usage,
            model: "gemini-4-neon",
            account: PlanUsageAccount(label: "work@example.com", note: nil),
            resetConsole: nil
        )
        let host = NSHostingView(rootView: PlanUsageIndicator(plan: plan))
        let fitting = host.fittingSize
        XCTAssertGreaterThanOrEqual(fitting.height, 24,
                                    "macOS PlanUsageIndicator pill should be at least 24pt tall (got \(fitting.height))")
        XCTAssertGreaterThanOrEqual(fitting.width, 50,
                                    "macOS PlanUsageIndicator pill should include bar, reading, and horizontal padding")

        let winSize = CGSize(width: 420, height: 340)
        let root = VStack {
            Spacer()
            HStack {
                Spacer()
                PlanUsageIndicator(plan: plan)
                Spacer()
            }
            .padding(.bottom, 20)
        }
        .frame(width: winSize.width, height: winSize.height)

        let windowHost = NSHostingView(rootView: root)
        windowHost.frame = NSRect(origin: .zero, size: winSize)
        let window = NSWindow(
            contentRect: NSRect(x: 200, y: 200, width: winSize.width, height: winSize.height),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = windowHost
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }
        windowHost.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))

        // Locate the pill's center-bottom near y = 20 + 12 = 32pt in AppKit window coordinates
        // (left side of the pill is over the 4pt progress bar, and y = 24 is in the empty area
        // below the 4pt bar where clicks previously dropped without .contentShape).
        let barOffsetPoint = NSPoint(x: winSize.width / 2 - 14, y: 24)
        try sendClick(in: window, at: barOffsetPoint)
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))

        let popoverWindow = window.childWindows?.first(where: { $0.isVisible })
        XCTAssertNotNil(popoverWindow,
                        "Clicking the progress bar area (including vertical pill padding) should open the Plan usage popover")
    }

    func testOtherAccountsSectionMeasuresCompactly() throws {
        let usage = try sampleUsage()
        let section = PlanUsageOtherAccountsSection(
            accounts: [
                PlanUsageOtherAccount(id: "work", label: "work@example.com", usage: usage, signedOut: false),
                PlanUsageOtherAccount(id: "personal", label: "personal@example.com", usage: nil, signedOut: true),
            ],
            canSwitch: true,
            switchingID: nil,
            onSwitch: { _ in },
            onSignIn: {}
        )
        .frame(width: 292)

        let host = NSHostingView(rootView: section)
        let fitting = host.fittingSize
        XCTAssertGreaterThan(fitting.height, 60, "Other accounts section should lay out both account rows")
        XCTAssertLessThan(fitting.height, 140, "Other accounts section should stay compact")
    }
}
