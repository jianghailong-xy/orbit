import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Renders real `SessionListRow` + `AgentSessionRow` inside a real macOS `List` (`NSTableView`)
/// hosted in an `NSWindow`, mutates a row's local `@State hovering` AFTER mount (reproducing the
/// exact runtime `.onHover` transition that previously left `.listRowBackground` stale/white),
/// verifies actual rendered pixels on the left, middle, and right of the row, and writes PNG
/// evidence to `src/macos/build/evidence/session-hover-macos/`.
@MainActor
final class MacSessionRowHoverShotsTests: XCTestCase {

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/session-hover-macos")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: "/tmp/session-hover-macos")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func makeSession(id: String, title: String, preview: String, minutesAgo: Double) throws -> Session {
        let iso = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-minutesAgo * 60))
        let payload: [String: Any] = [
            "id": id,
            "title": title,
            "agentId": "agent-1",
            "status": "IDLE",
            "lifecycleState": "OPEN",
            "createdAt": iso,
            "updatedAt": iso,
            "lastTurnAt": iso,
            "lastAssistantText": preview,
        ]
        let data = try JSONSerialization.data(withJSONObject: payload)
        return try JSONDecoder().decode(Session.self, from: data)
    }

    @Observable
    final class HoverProbeHost {
        var hoveredID: String? = nil
    }

    private struct RealSessionListHarness: View {
        let app: AppModel
        let sessions: [Session]
        let probe: HoverProbeHost
        let scheme: ColorScheme

        var body: some View {
            List(selection: .constant(Set([app.selectedAgentSessionID].compactMap { $0 }))) {
                TitledListSection {
                    ForEach(sessions) { session in
                        SessionListRow(
                            subject: session,
                            navigation: .selection,
                            dragTitle: session.title ?? "Untitled session",
                            content: {
                                AgentSessionRow(session: session, deleted: false, projectMark: nil)
                            },
                            menu: {
                                Button("Rename…") {}
                                Button("Pin") {}
                                Divider()
                                Button("Delete", role: .destructive) {}
                            }
                        )
                    }
                } title: {
                    Text("2–7 days ago").textCase(nil)
                }
            }
            .orbitRevealSurface()
            .orbitListSelectionByRows()
            .listStyle(.plain)
            .environment(\.orbitListRowHorizontalInset, OrbitTokens.Space.sessionColGutter)
            .environment(\.macSessionRowHoverProbeID, probe.hoveredID)
            .environment(app)
            .background(Color.orbitSurface)
            .environment(\.colorScheme, scheme)
        }
    }

    private func renderRealList(
        name: String,
        selectedID: String?,
        hoveredID: String?,
        scheme: ColorScheme
    ) throws -> NSBitmapImageRep {
        _ = NSApplication.shared
        let sessions = [
            try makeSession(id: "s1", title: "Task: Android: orbitd.io preview link", preview: "Android orbitd.io link fix not implemented yet", minutesAgo: 2880),
            try makeSession(id: "s2", title: "Task: Task runs spend a lot of time", preview: "The original task was cancelled and restarted cleanly", minutesAgo: 4320),
            try makeSession(id: "s3", title: "Task: Merge the multipart upload fix", preview: "Merge verified but not pushed: 2 pre-existing warnings", minutesAgo: 4380),
        ]
        let app = AppModel()
        app.selectedAgentSessionID = selectedID
        let probe = HoverProbeHost()

        let size = NSSize(width: 340, height: 260)
        let hosting = NSHostingView(rootView: RealSessionListHarness(app: app, sessions: sessions, probe: probe, scheme: scheme))
        hosting.frame = NSRect(origin: .zero, size: size)
        hosting.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.appearance = hosting.appearance
        window.contentView = hosting
        window.orderFrontRegardless()

        // Pass 1: mount & paint with hoveredID == nil (so NSTableRowView caches unhovered state).
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        hosting.layoutSubtreeIfNeeded()
        hosting.displayIfNeeded()

        // Pass 2: mutate @State hovering via hoverProbeID AFTER mount, matching live .onHover.
        probe.hoveredID = hoveredID
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        hosting.layoutSubtreeIfNeeded()
        hosting.displayIfNeeded()

        let rep = try XCTUnwrap(hosting.bitmapImageRepForCachingDisplay(in: hosting.bounds))
        hosting.cacheDisplay(in: hosting.bounds, to: rep)

        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: evidenceDir.appendingPathComponent("\(name).png"))
        XCTAssertGreaterThan(png.count, 1_000, "\(name).png looks empty")

        window.orderOut(nil)
        return rep
    }

    /// Scans a vertical strip at `ptX` within `ptYRange` (in view points) for any pixel matching `(tr, tg, tb)` within `tol`.
    private func hasColorInColumn(
        _ rep: NSBitmapImageRep,
        ptX: CGFloat,
        ptYRange: ClosedRange<CGFloat> = 45...255,
        target: (Int, Int, Int),
        tol: Int = 6
    ) -> Bool {
        let scaleX = CGFloat(rep.pixelsWide) / 340.0
        let scaleY = CGFloat(rep.pixelsHigh) / 260.0
        let px = min(max(Int(ptX * scaleX), 0), rep.pixelsWide - 1)
        let pyStart = min(max(Int(ptYRange.lowerBound * scaleY), 0), rep.pixelsHigh - 1)
        let pyEnd = min(max(Int(ptYRange.upperBound * scaleY), pyStart), rep.pixelsHigh - 1)
        var pixel = [Int](repeating: 0, count: max(rep.samplesPerPixel, 4))
        for py in pyStart...pyEnd {
            rep.getPixel(&pixel, atX: px, y: py)
            if abs(pixel[0] - target.0) <= tol && abs(pixel[1] - target.1) <= tol && abs(pixel[2] - target.2) <= tol {
                return true
            }
        }
        return false
    }

    func testRealListHoverRepaintsFullRowBackgroundInLightMode() throws {
        // Row s1 selected, row s2 hovered AFTER mount.
        let rep = try renderRealList(name: "macos-real-list-hover-light", selectedID: "s1", hoveredID: "s2", scheme: .light)

        // Left side inside the pill (x = 34pt) MUST show --bg-hover (#F5F6F7 = 245,246,247),
        // NOT stay pure white as happened when drawn in .listRowBackground.
        XCTAssertTrue(hasColorInColumn(rep, ptX: 34, target: (245, 246, 247)),
                      "hovered row's left edge (x=34pt) must render --bg-hover (#F5F6F7) inside real NSTableView List")
        // Center of the row (x = 170pt) must also carry --bg-hover.
        XCTAssertTrue(hasColorInColumn(rep, ptX: 170, target: (245, 246, 247)),
                      "hovered row's center (x=170pt) must render --bg-hover (#F5F6F7)")
        // Trailing ⋯ button (x = 304pt, inside 288...320pt) uses --bg-hover-strong (#E3E6EB).
        XCTAssertTrue(hasColorInColumn(rep, ptX: 304, target: (227, 230, 235)),
                      "hovered row's trailing ⋯ button (x=304pt) must render --bg-hover-strong (#E3E6EB)")
        // Selected row s1 (x = 34pt) shows --brand-tint (#EAF1FF = 234,241,255).
        XCTAssertTrue(hasColorInColumn(rep, ptX: 34, target: (234, 241, 255)),
                      "selected row's left edge (x=34pt) must render --brand-tint (#EAF1FF)")
        // Pill edges must align flush with the 12pt session column gutter (x = 12...328pt), not double-inset by NSTableView's 8/9pt cell spacing.
        XCTAssertTrue(hasColorInColumn(rep, ptX: 14, target: (234, 241, 255)),
                      "selected row pill must start at the 12pt session column gutter (x=14pt renders --brand-tint)")
        XCTAssertTrue(hasColorInColumn(rep, ptX: 325, target: (234, 241, 255)),
                      "selected row pill must reach the 12pt trailing gutter (x=325pt renders --brand-tint)")
        XCTAssertTrue(hasColorInColumn(rep, ptX: 14, target: (245, 246, 247)),
                      "hovered row pill must start at the 12pt session column gutter (x=14pt renders --bg-hover)")
        XCTAssertTrue(hasColorInColumn(rep, ptX: 325, target: (245, 246, 247)),
                      "hovered row pill must reach the 12pt trailing gutter (x=325pt renders --bg-hover)")
        // Outer gutter (x = 6pt, 10pt, 330pt) stays clean white (#FFFFFF).
        XCTAssertFalse(hasColorInColumn(rep, ptX: 6, target: (245, 246, 247)),
                       "outer session gutter (x=6pt) must remain clean surface")
        XCTAssertFalse(hasColorInColumn(rep, ptX: 10, target: (234, 241, 255)),
                       "outside leading 12pt gutter (x=10pt) must remain clean surface")
        XCTAssertFalse(hasColorInColumn(rep, ptX: 330, target: (234, 241, 255)),
                       "outside trailing 12pt gutter (x=330pt) must remain clean surface")
    }

    func testRealListSelectedRowHoverDeepensToBrandTintHoverInLightMode() throws {
        // Row s1 both selected AND hovered AFTER mount.
        let rep = try renderRealList(name: "macos-real-list-selected-hover-light", selectedID: "s1", hoveredID: "s1", scheme: .light)

        // Left side inside pill (x = 34pt) must deepen to --brand-tint-hover (#E1EBFF = 225,235,255).
        XCTAssertTrue(hasColorInColumn(rep, ptX: 34, target: (225, 235, 255)),
                      "selected + hovered row's left edge (x=34pt) must deepen to --brand-tint-hover (#E1EBFF)")
        // Trailing ⋯ button uses selectedKebabFill (#D0DFFF = 208,223,255).
        XCTAssertTrue(hasColorInColumn(rep, ptX: 304, target: (208, 223, 255)),
                      "selected + hovered row's ⋯ button (x=304pt) must render #D0DFFF")
    }

    func testRealListHoverRepaintsFullRowBackgroundInDarkMode() throws {
        let rep = try renderRealList(name: "macos-real-list-hover-dark", selectedID: "s1", hoveredID: "s2", scheme: .dark)

        // Left side inside pill (x = 34pt) must render dark --bg-hover (#343437 = 52,52,55).
        XCTAssertTrue(hasColorInColumn(rep, ptX: 34, target: (52, 52, 55), tol: 6),
                      "dark hovered row's left edge (x=34pt) must render --bg-hover (#343437)")
        // Trailing ⋯ button uses dark --bg-hover-strong (#424246 = 66,66,70).
        XCTAssertTrue(hasColorInColumn(rep, ptX: 304, target: (66, 66, 70), tol: 6),
                      "dark hovered row's ⋯ button (x=304pt) must render --bg-hover-strong (#424246)")
    }
}
