import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// A guard's diagnostic commands on the Mac (docs/condition-triggers-design.md §7): the create card's "Its runs may run" line under
/// the probe command, the widen card for new diagnostic commands, and a condition run's Refused line. Each is the real view over the
/// server's JSON, at a Mac window's width and a phone's, light and dark. PNGs land in `src/macos/build/evidence/diagnostics-macos/`.
@MainActor
final class DiagnosticsShotsTests: XCTestCase {
    private var dir: URL {
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/diagnostics-macos")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func frame<V: View>(_ name: String, width: CGFloat, @ViewBuilder _ view: () -> V) throws {
        for scheme in [ColorScheme.light, .dark] {
            let content = view()
                .environment(AppModel())
                .environment(\.controlActiveState, .key)
                .padding(16)
                .frame(width: width, alignment: .topLeading)
                .background(Color(nsColor: .windowBackgroundColor))
            let host = NSHostingView(rootView: content)
            host.frame = NSRect(x: 0, y: 0, width: width, height: 420)
            let size = host.fittingSize
            host.frame = NSRect(x: 0, y: 0, width: width, height: size.height)
            let window = KeyWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
            window.contentView = host
            window.makeKeyAndOrderFront(nil)
            host.layoutSubtreeIfNeeded()
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
            let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            let device = width < 500 ? "phone" : "mac"
            try png.write(to: dir.appendingPathComponent("\(device)-\(scheme == .dark ? "dark" : "light")-\(name).png"))
        }
    }

    func testFrames() throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        typealias F = DiagnosticsShotsFixture
        let create = F.decode(ScheduleCard.self, F.createCard)
        let widen = F.decode(ScheduleCard.self, F.widenCard)
        let run = F.decode(ScheduleRunView.self, F.run)
        let schedule = F.schedule
        // What the cards say, before they are drawn.
        XCTAssertEqual(create.when?.condition?.diagnostics?.label, "Its runs may run")
        XCTAssertEqual(create.when?.condition?.diagnostics?.commands, ["ceph -s", "ceph osd df"])
        let text = try XCTUnwrap(ScheduleDisplay.envelopeCard(widen, scheduleTitle: schedule.title, ruleNow: schedule.rule))
        XCTAssertEqual(text.title, "Let Ceph capacity guard run new diagnostic commands?")
        XCTAssertEqual(text.keep, "Keep the approved commands")
        XCTAssertEqual(text.now?.text, "No diagnostic commands")
        XCTAssertEqual(text.asked.text, "ceph -s; ceph osd df")
        XCTAssertEqual(ConditionDisplay.refusedText(run), "Refused · ceph osd purge 3; rm -rf /var/lib/ceph")
        for width in [CGFloat(900), 390] {
            try frame("1-create-card", width: width) { ScheduleCreateCardView(card: create, decide: { _ in .done }) }
            try frame("2-widen-card", width: width) {
                ScheduleEnvelopeCardView(card: widen, scheduleTitle: schedule.title, ruleNow: schedule.rule, decide: { _ in .done })
            }
            try frame("3-run-refused", width: width) { ScheduleRunStripView(schedule: schedule, run: run) }
        }
    }
}

/// A borderless window that can be key, so the accent draws as it does in the app (an inactive window greys it).
private final class KeyWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}
