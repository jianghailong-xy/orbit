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

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/plan-usage-popover")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func sampleUsage() throws -> PlanUsageSnapshot {
        let json = """
        {"provider": "antigravity", "buckets": [
          {"id": "gemini-weekly", "window": "weekly", "remainingFraction": 0.57, "resetTime": "2026-12-16T01:45:00Z"},
          {"id": "gemini-5h", "window": "5h", "remainingFraction": 0.88, "resetTime": "2026-12-10T06:45:00Z"}]}
        """
        return try JSONDecoder().decode(PlanUsageSnapshot.self, from: Data(json.utf8))
    }

    private func multiAccountUsage() throws -> (PlanUsageSnapshot, PlanUsageSnapshot, PlanUsageSnapshot) {
        let primary = try JSONDecoder().decode(PlanUsageSnapshot.self, from: Data("""
        {"provider": "antigravity", "buckets": [
          {"id": "gemini-weekly", "window": "weekly", "remainingFraction": 0.57, "resetTime": "2026-12-16T01:45:00Z"},
          {"id": "gemini-5h", "window": "5h", "remainingFraction": 0.88, "resetTime": "2026-12-10T06:45:00Z"},
          {"id": "3p-weekly", "window": "weekly", "remainingFraction": 0.72, "resetTime": "2026-12-16T01:45:00Z"}]}
        """.utf8))
        let backup = try JSONDecoder().decode(PlanUsageSnapshot.self, from: Data("""
        {"provider": "antigravity", "buckets": [
          {"id": "gemini-5h", "window": "5h", "remainingFraction": 0.82, "resetTime": "2026-12-10T18:30:00Z"}]}
        """.utf8))
        let spent = try JSONDecoder().decode(PlanUsageSnapshot.self, from: Data("""
        {"provider": "antigravity", "buckets": [
          {"id": "gemini-weekly", "window": "weekly", "remainingFraction": 0.0, "resetTime": "2026-12-14T09:00:00Z"}]}
        """.utf8))
        return (primary, backup, spent)
    }

    private func compositePopoverShot(
        window: NSWindow,
        host: NSView,
        popoverWindow: NSWindow,
        winSize: CGSize,
        dark: Bool,
        filename: String
    ) throws {
        let wf = window.frame
        let canvas = NSImage(size: winSize)
        canvas.lockFocus()
        if let baseRep = host.bitmapImageRepForCachingDisplay(in: host.bounds) {
            host.cacheDisplay(in: host.bounds, to: baseRep)
            baseRep.draw(in: NSRect(origin: .zero, size: winSize))
        }
        if let popContent = popoverWindow.contentView {
            popoverWindow.appearance = window.appearance
            popContent.appearance = window.appearance
            popContent.needsDisplay = true
            RunLoop.main.run(until: Date().addingTimeInterval(0.1))
            if let popRep = popContent.bitmapImageRepForCachingDisplay(in: popContent.bounds) {
                popContent.cacheDisplay(in: popContent.bounds, to: popRep)
                let contentOrigin = window.contentRect(forFrameRect: wf).origin
                let popScreenOrigin = popoverWindow.convertToScreen(popContent.convert(popContent.bounds, to: nil)).origin
                let dest = NSRect(
                    x: popScreenOrigin.x - contentOrigin.x,
                    y: popScreenOrigin.y - contentOrigin.y,
                    width: popContent.bounds.width,
                    height: popContent.bounds.height
                )
                NSGraphicsContext.saveGraphicsState()
                let path = NSBezierPath(roundedRect: dest, xRadius: 12, yRadius: 12)
                let shadow = NSShadow()
                shadow.shadowColor = NSColor.black.withAlphaComponent(dark ? 0.45 : 0.16)
                shadow.shadowBlurRadius = 18
                shadow.shadowOffset = NSSize(width: 0, height: -6)
                shadow.set()
                (dark ? NSColor(srgbRed: 0.169, green: 0.169, blue: 0.180, alpha: 1) : NSColor.white).setFill()
                path.fill()
                NSGraphicsContext.restoreGraphicsState()
                NSGraphicsContext.saveGraphicsState()
                path.addClip()
                popRep.draw(in: dest)
                NSGraphicsContext.restoreGraphicsState()
                (dark ? NSColor.white.withAlphaComponent(0.14) : NSColor.black.withAlphaComponent(0.12)).setStroke()
                path.lineWidth = 0.75
                path.stroke()
            }
        }
        canvas.unlockFocus()
        if let tiff = canvas.tiffRepresentation,
           let rep = NSBitmapImageRep(data: tiff),
           let png = rep.representation(using: .png, properties: [:]) {
            try png.write(to: evidenceDir.appendingPathComponent(filename))
        }
    }

    private func captureCard<V: View>(_ view: V, dark: Bool, filename: String) throws {
        let host = NSHostingView(rootView: view)
        let fitting = host.fittingSize
        let size = CGSize(width: ceil(fitting.width), height: ceil(fitting.height))
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = host
        defer { window.orderOut(nil) }
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: evidenceDir.appendingPathComponent(filename))
        XCTAssertGreaterThan(png.count, 1_000)
    }

    func testVisualEvidenceShots() throws {
        _ = NSApplication.shared
        let (usage, backup, spent) = try multiAccountUsage()
        let plan = FooterPlanUsage(
            usage: usage,
            model: "gemini-4-neon",
            account: PlanUsageAccount(label: "work@example.com", note: "Automatic — moves to another account when this one hits its limit"),
            resetConsole: nil
        )
        let winSize = CGSize(width: 560, height: 500)

        // 1. Live composer footer + clicked Plan usage popover (Light & Dark)
        for dark in [false, true] {
            let scene = VStack(spacing: 0) {
                Spacer()
                VStack(alignment: .leading, spacing: 0) {
                    Text("Ask anything…")
                        .font(.orbitComposer)
                        .foregroundStyle(OrbitTokens.Palette.text4)
                        .padding(.horizontal, 16)
                        .padding(.top, 15)
                        .padding(.bottom, 12)
                    HStack(spacing: 8) {
                        Image(systemName: "plus")
                            .font(.orbitGlyph)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .frame(width: 32, height: 32)
                        Text("Default")
                            .font(.orbitListSubtitle)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                        Spacer(minLength: 8)
                        (Text("Gemini 4 Neon").fontWeight(.semibold).foregroundStyle(OrbitTokens.Palette.text1)
                            + Text(" Default").foregroundStyle(OrbitTokens.Palette.text2))
                            .font(.orbitListSubtitle)
                            .lineLimit(1)
                        PlanUsageIndicator(plan: plan)
                        HStack(spacing: 5) {
                            Circle()
                                .stroke(OrbitTokens.Palette.borderSubtle, lineWidth: 2.5)
                                .overlay(
                                    Circle()
                                        .trim(from: 0, to: 0.12)
                                        .stroke(OrbitTokens.Palette.brand, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                                        .rotationEffect(.degrees(-90))
                                )
                                .frame(width: 14, height: 14)
                            Text("12%")
                                .font(.orbitMeta)
                                .monospacedDigit()
                                .foregroundStyle(OrbitTokens.Palette.text2)
                        }
                        Image(systemName: "arrow.up")
                            .font(.orbitSendGlyph)
                            .foregroundStyle(.white)
                            .frame(width: 32, height: 32)
                            .background(Circle().fill(OrbitTokens.Palette.border))
                    }
                    .padding(.horizontal, 8)
                    .padding(.top, 4)
                    .padding(.bottom, 8)
                }
                .background(OrbitTokens.Palette.bgRaised, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.10), lineWidth: 1))
                .shadow(color: .black.opacity(dark ? 0.35 : 0.06), radius: 12, y: 4)
                .padding(.horizontal, 20)
                .padding(.bottom, 20)
            }
            .frame(width: winSize.width, height: winSize.height)
            .background(OrbitTokens.Palette.bgBase)

            let host = NSHostingView(rootView: scene)
            host.frame = NSRect(origin: .zero, size: winSize)
            let window = NSWindow(
                contentRect: NSRect(x: 200, y: 200, width: winSize.width, height: winSize.height),
                styleMask: [.titled, .closable],
                backing: .buffered,
                defer: false
            )
            window.isReleasedWhenClosed = false
            window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            window.contentView = host
            window.makeKeyAndOrderFront(nil)
            defer { window.orderOut(nil) }
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.25))

            // Click the Plan usage progress bar pill (x ≈ 402, y ≈ 44 in the bottom toolbar)
            try sendClick(in: window, at: NSPoint(x: 396, y: 44))
            RunLoop.main.run(until: Date().addingTimeInterval(0.45))
            let popWindow = try XCTUnwrap(window.childWindows?.first(where: { $0.isVisible }),
                                          "Clicking the Plan usage bar in the composer footer should open the popover")
            try compositePopoverShot(
                window: window,
                host: host,
                popoverWindow: popWindow,
                winSize: winSize,
                dark: dark,
                filename: dark ? "plan-usage-live-dark.png" : "plan-usage-live-light.png"
            )
        }

        // 2. Multi-account Plan usage popover body (Light & Dark)
        for dark in [false, true] {
            let popCard = VStack(alignment: .leading, spacing: 14) {
                Text("Plan usage")
                    .font(.orbitListTitle.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                PlanUsageAccountRow(
                    account: PlanUsageAccount(label: "work@example.com",
                                              note: "Automatic — moves to another account when this one hits its limit"),
                    compact: true
                )
                PlanUsageDetailRows(rows: usage.currentRows(), provider: usage.provider, compact: true)
                PlanUsageOtherAccountsSection(
                    accounts: [
                        PlanUsageOtherAccount(id: "backup", label: "backup@example.com", usage: backup, signedOut: false),
                        PlanUsageOtherAccount(id: "team", label: "team@example.com", usage: spent, signedOut: false),
                        PlanUsageOtherAccount(id: "old", label: "personal@example.com", usage: nil, signedOut: true),
                    ],
                    canSwitch: true,
                    switchingID: nil,
                    onSwitch: { _ in },
                    onSignIn: {}
                )
            }
            .padding(14)
            .frame(width: 320)
            .background(OrbitTokens.Palette.bgRaised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.border, lineWidth: 0.75))
            .shadow(color: .black.opacity(dark ? 0.45 : 0.14), radius: 16, y: 8)
            .padding(24)
            .background(OrbitTokens.Palette.canvas)

            try captureCard(popCard, dark: dark,
                            filename: dark ? "plan-usage-multi-dark.png" : "plan-usage-multi-light.png")
        }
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
