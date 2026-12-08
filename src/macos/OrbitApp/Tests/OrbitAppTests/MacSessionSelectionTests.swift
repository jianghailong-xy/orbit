import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Regression test for macOS session list selection marking:
/// Wrapping outer `List` rows (`SessionListEntryRow` / `SessionRow`) in `.equatable()` causes
/// SwiftUI's `List` to drop `.listRowBackground` / `.listRowInsets` / `.listRowSeparator`
/// emitted inside the `EquatableView` subtree. Hosting real `List` rows in an `NSWindow` verifies
/// that the selected row paints `--brand-tint`, moves its highlight when
/// `app.selectedAgentSessionID` changes, and keeps unselected rows unhighlighted.
@MainActor
final class MacSessionSelectionTests: XCTestCase {
    private func makeSession(id: String, title: String, running: Bool) -> Session {
        let iso = "2026-12-08T04:10:00Z"
        return Session(
            id: id,
            title: title,
            status: running ? .running : .awaitingInput,
            runState: running ? .running : .awaitingInput,
            lifecycleState: .open,
            agentId: "agent-1",
            assignedRunnerId: "runner-1",
            pendingApprovals: 0,
            branch: "main",
            updatedAt: iso,
            lastAssistantText: "Preview for \(title)",
            lastTurnAt: iso
        )
    }

    private struct HarnessList: View {
        @Environment(AppModel.self) private var app
        let sessions: [Session]
        let usePlainSessionRow: Bool
        @State private var drag = SessionDragState()

        private var selection: Binding<Set<String>> {
            Binding(
                get: { Set(app.selectedAgentSessionID.map { [$0] } ?? []) },
                set: { app.selectedAgentSessionID = $0.first }
            )
        }

        var body: some View {
            List(selection: selection) {
                TitledListSection {
                    ForEach(sessions) { session in
                        if usePlainSessionRow {
                            SessionRow(
                                session: session,
                                navigation: .selection,
                                scope: .open,
                                onTag: {},
                                onShare: {},
                                onMove: nil
                            )
                        } else {
                            SessionListEntryRow(
                                session: session,
                                project: nil,
                                mark: nil,
                                view: .open,
                                agentID: "agent-1",
                                navigation: .selection,
                                drag: drag,
                                dropTargets: false,
                                onTag: { _ in },
                                onShare: { _ in },
                                onMove: { _ in }
                            )
                        }
                    }
                } title: {
                    Text("Today").textCase(nil)
                }
            }
            .orbitRevealSurface()
            .orbitListSelectionByRows()
            .listStyle(.plain)
            .background(OrbitTokens.Palette.bgBase)
            .environment(\.colorScheme, .light)
            .environment(\.liveRowCues, false)
        }
    }

    private func pumpRunLoop(_ duration: TimeInterval = 0.2) {
        RunLoop.main.run(until: Date().addingTimeInterval(duration))
    }

    private func firstTableView(in root: NSView) -> NSTableView? {
        var queue = [root]
        while !queue.isEmpty {
            let next = queue.removeFirst()
            if let table = next as? NSTableView { return table }
            queue.append(contentsOf: next.subviews)
        }
        return nil
    }

    private func samplePixel(in rep: NSBitmapImageRep, host: NSView, pointInHost: NSPoint) throws -> (r: Int, g: Int, b: Int) {
        let scaleX = CGFloat(rep.pixelsWide) / max(host.bounds.width, 1)
        let scaleY = CGFloat(rep.pixelsHigh) / max(host.bounds.height, 1)
        let yFromTop = host.isFlipped ? pointInHost.y : (host.bounds.height - pointInHost.y)
        let px = max(0, min(rep.pixelsWide - 1, Int((pointInHost.x * scaleX).rounded())))
        let py = max(0, min(rep.pixelsHigh - 1, Int((yFromTop * scaleY).rounded())))
        let color = try XCTUnwrap(rep.colorAt(x: px, y: py)?.usingColorSpace(.sRGB))
        return (
            r: Int((color.redComponent * 255).rounded()),
            g: Int((color.greenComponent * 255).rounded()),
            b: Int((color.blueComponent * 255).rounded())
        )
    }

    private func assertBrandTint(_ rgb: (r: Int, g: Int, b: Int), _ label: String, file: StaticString = #filePath, line: UInt = #line) {
        // Light-mode `--brand-tint` (#EAF1FF, sRGB ~#EEF4FF) has a distinctly higher blue channel than red.
        XCTAssertGreaterThanOrEqual(rgb.b - rgb.r, 12, "\(label) should paint --brand-tint, got rgb=\(rgb)", file: file, line: line)
        XCTAssertGreaterThanOrEqual(rgb.b, 240, "\(label) blue channel should stay light tint, got rgb=\(rgb)", file: file, line: line)
    }

    private func assertWhite(_ rgb: (r: Int, g: Int, b: Int), _ label: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertGreaterThanOrEqual(rgb.r, 248, "\(label) should be white, got rgb=\(rgb)", file: file, line: line)
        XCTAssertGreaterThanOrEqual(rgb.g, 248, "\(label) should be white, got rgb=\(rgb)", file: file, line: line)
        XCTAssertGreaterThanOrEqual(rgb.b, 248, "\(label) should be white, got rgb=\(rgb)", file: file, line: line)
        XCTAssertLessThanOrEqual(abs(rgb.b - rgb.r), 4, "\(label) should not carry a tint, got rgb=\(rgb)", file: file, line: line)
    }

    private func verifySelectionMarksRow(usePlainSessionRow: Bool) throws {
        let app = AppModel()
        let sessions = [
            makeSession(id: "s1", title: "First session", running: false),
            makeSession(id: "s2", title: "Second session", running: false),
            makeSession(id: "s3", title: "Third session", running: false),
        ]
        app.selectedAgentSessionID = "s1"

        let size = NSSize(width: 360, height: 320)
        let host = NSHostingView(rootView: HarnessList(sessions: sessions, usePlainSessionRow: usePlainSessionRow).environment(app))
        host.frame = NSRect(origin: .zero, size: size)
        host.appearance = NSAppearance(named: .aqua)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        host.layoutSubtreeIfNeeded()
        pumpRunLoop(0.25)

        let table = try XCTUnwrap(firstTableView(in: host), "List should host an NSTableView")
        XCTAssertEqual(table.selectionHighlightStyle, .none, "TableHighlightRemover must disable native AppKit selection highlight")
        XCTAssertGreaterThanOrEqual(table.numberOfRows, 4, "Header + 3 session rows expected")

        func captureRowBackground(rowIndex: Int) throws -> (r: Int, g: Int, b: Int) {
            // Capture from `host` (not `table`) so transparent unselected rows composite over `bgBase`.
            let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let rowRect = table.rect(ofRow: rowIndex)
            // Sample inside the right side of the 20pt-inset pill, clear of title/time/subtitle text.
            let pointInTable = NSPoint(x: rowRect.maxX - 30, y: rowRect.maxY - 12)
            let pointInHost = host.convert(pointInTable, from: table)
            return try samplePixel(in: rep, host: host, pointInHost: pointInHost)
        }

        // Initial selection: row 1 (s1) marked, rows 2 (s2) and 3 (s3) white.
        assertBrandTint(try captureRowBackground(rowIndex: 1), "initially selected s1")
        assertWhite(try captureRowBackground(rowIndex: 2), "unselected s2")
        assertWhite(try captureRowBackground(rowIndex: 3), "unselected s3")

        // Change selection to s3: s1 clears to white, s3 paints --brand-tint.
        app.selectedAgentSessionID = "s3"
        host.layoutSubtreeIfNeeded()
        pumpRunLoop(0.25)

        assertWhite(try captureRowBackground(rowIndex: 1), "previously selected s1 after switch")
        assertWhite(try captureRowBackground(rowIndex: 2), "unselected s2 after switch")
        assertBrandTint(try captureRowBackground(rowIndex: 3), "newly selected s3 after switch")
    }

    func testEquatableSessionListEntryRowMarksSelectedSession() throws {
        try verifySelectionMarksRow(usePlainSessionRow: false)
    }

    func testEquatableSessionRowMarksSelectedSession() throws {
        try verifySelectionMarksRow(usePlainSessionRow: true)
    }
}
