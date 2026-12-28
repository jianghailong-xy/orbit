import AppKit
import Observation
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
                    ForEach(Array(sessions.enumerated()), id: \.element.id) { idx, session in
                        let nextID = idx + 1 < sessions.count ? sessions[idx + 1].id : nil
                        if usePlainSessionRow {
                            SessionRow(
                                session: session,
                                navigation: .selection,
                                scope: .open,
                                onTag: {},
                                onShare: {},
                                onMove: nil,
                                nextSessionID: nextID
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
                                nextSessionID: nextID,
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
        allTableViews(in: root).first
    }

    private func allTableViews(in root: NSView) -> [NSTableView] {
        var result: [NSTableView] = []
        var queue = [root]
        while !queue.isEmpty {
            let next = queue.removeFirst()
            if let table = next as? NSTableView {
                result.append(table)
                continue
            }
            queue.append(contentsOf: next.subviews)
        }
        return result
    }

    private struct OverlayHarness: View {
        let sessions: [Session]

        var body: some View {
            ZStack(alignment: .trailing) {
                List {
                    ForEach(0..<12, id: \.self) { index in
                        Text("Transcript line \(index)")
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .listStyle(.plain)

                HarnessList(sessions: sessions, usePlainSessionRow: false)
                    .frame(width: 320)
            }
            .environment(\.colorScheme, .light)
        }
    }

    @Observable
    fileprivate final class ExpandableState {
        var expanded = false
    }

    private struct ExpandableHarness: View {
        let state: ExpandableState
        let sessions: [Session]

        var body: some View {
            HarnessList(sessions: sessions, usePlainSessionRow: false)
                .frame(width: state.expanded ? 360 : 0)
        }
    }

    private func samplePixel(in rep: NSBitmapImageRep, host: NSView, pointInHost: NSPoint) throws -> (r: Int, g: Int, b: Int) {
        let scaleX = CGFloat(rep.pixelsWide) / max(host.bounds.width, 1)
        let scaleY = CGFloat(rep.pixelsHigh) / max(host.bounds.height, 1)
        let yFromTop = host.isFlipped ? pointInHost.y : (host.bounds.height - pointInHost.y)
        // The pixel the point is in. Rounding to the nearest takes a point just above a row's edge into that row on a 1x display.
        let px = max(0, min(rep.pixelsWide - 1, Int((pointInHost.x * scaleX).rounded(.down))))
        let py = max(0, min(rep.pixelsHigh - 1, Int((yFromTop * scaleY).rounded(.down))))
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

        // Even when the table holds focus and the row is emphasized, the outer gutters outside the
        // rounded pill must stay white (no native blue AppKit selection rectangle).
        window.makeFirstResponder(table)
        if let rowView = table.rowView(atRow: 3, makeIfNecessary: false) {
            rowView.isEmphasized = true
        }
        host.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let rowRect = table.rect(ofRow: 3)
        let leftGutter = host.convert(NSPoint(x: rowRect.minX + 4, y: rowRect.midY), from: table)
        let rightGutter = host.convert(NSPoint(x: rowRect.maxX - 4, y: rowRect.midY), from: table)
        let topFlush = host.convert(NSPoint(x: rowRect.midX, y: rowRect.minY + 0.5), from: table)
        let aboveTopLeftCorner = host.convert(NSPoint(x: rowRect.minX + 13, y: rowRect.minY - 0.5), from: table)
        let aboveCenter = host.convert(NSPoint(x: rowRect.midX, y: rowRect.minY - 0.5), from: table)
        assertWhite(try samplePixel(in: rep, host: host, pointInHost: leftGutter), "selected row left gutter")
        assertWhite(try samplePixel(in: rep, host: host, pointInHost: rightGutter), "selected row right gutter")
        assertBrandTint(try samplePixel(in: rep, host: host, pointInHost: topFlush), "selected row top edge")
        assertWhite(try samplePixel(in: rep, host: host, pointInHost: aboveTopLeftCorner), "row above selected must hide hairline above rounded corner")
        assertWhite(try samplePixel(in: rep, host: host, pointInHost: aboveCenter), "row above selected must hide bottom hairline")

        // The hairline is only a few levels off white, so it is also told from its own row's background, 3pt further up.
        func hairlineShows(above row: Int, x: CGFloat) throws -> Bool {
            let rect = table.rect(ofRow: row)
            let edge = host.convert(NSPoint(x: rect.minX + x, y: rect.minY - 0.5), from: table)
            let background = host.convert(NSPoint(x: rect.minX + x, y: rect.minY - 3.5), from: table)
            return try samplePixel(in: rep, host: host, pointInHost: edge) != samplePixel(in: rep, host: host, pointInHost: background)
        }
        for x in [13, rowRect.width / 2] {
            XCTAssertTrue(try hairlineShows(above: 2, x: x), "row above an unselected row must draw its bottom hairline, at \(x)")
            XCTAssertFalse(try hairlineShows(above: 3, x: x), "row above selected must hide its bottom hairline, at \(x)")
        }
    }

    func testEquatableSessionListEntryRowMarksSelectedSession() throws {
        try verifySelectionMarksRow(usePlainSessionRow: false)
    }

    func testEquatableSessionRowMarksSelectedSession() throws {
        try verifySelectionMarksRow(usePlainSessionRow: true)
    }

    /// Regression test: a selectable `List` overlaid on top of another `List` (such as
    /// `SessionProjectPage` overlaying `ConsoleView` in a narrow macOS window) must disable the
    /// native highlight on the *overlay* table, never on the background transcript table.
    func testOverlayListDisablesHighlightOnOverlayTableNotBackgroundList() throws {
        let app = AppModel()
        let sessions = [
            makeSession(id: "s1", title: "First session", running: false),
            makeSession(id: "s2", title: "Second session", running: false),
        ]
        app.selectedAgentSessionID = "s2"

        let size = NSSize(width: 760, height: 320)
        let host = NSHostingView(rootView: OverlayHarness(sessions: sessions).environment(app))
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

        let tables = allTableViews(in: host)
        XCTAssertEqual(tables.count, 2, "Expected background transcript List and foreground overlay List")
        let backgroundTable = tables[0]
        let overlayTable = tables[1]

        XCTAssertNotEqual(
            backgroundTable.identifier,
            MacArrowKeyHandling.selectableListTableIdentifier,
            "TableHighlightRemover must not latch onto the background transcript table"
        )
        XCTAssertEqual(
            overlayTable.identifier,
            MacArrowKeyHandling.selectableListTableIdentifier,
            "TableHighlightRemover must tag the foreground overlay table"
        )
        XCTAssertEqual(
            overlayTable.selectionHighlightStyle,
            .none,
            "TableHighlightRemover must disable native AppKit selection highlight on the overlay table"
        )

        window.makeFirstResponder(overlayTable)
        if let rowView = overlayTable.rowView(atRow: 2, makeIfNecessary: false) {
            rowView.isEmphasized = true
        }
        host.layoutSubtreeIfNeeded()

        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let rowRect = overlayTable.rect(ofRow: 2)
        let leftGutter = host.convert(NSPoint(x: rowRect.minX + 4, y: rowRect.midY), from: overlayTable)
        let rightGutter = host.convert(NSPoint(x: rowRect.maxX - 4, y: rowRect.midY), from: overlayTable)
        let pillPoint = host.convert(NSPoint(x: rowRect.maxX - 30, y: rowRect.maxY - 12), from: overlayTable)
        assertWhite(try samplePixel(in: rep, host: host, pointInHost: leftGutter), "overlay selected row left gutter")
        assertWhite(try samplePixel(in: rep, host: host, pointInHost: rightGutter), "overlay selected row right gutter")
        assertBrandTint(try samplePixel(in: rep, host: host, pointInHost: pillPoint), "overlay selected row pill")
    }

    /// Regression test: a `List` mounted with zero width (for example while collapsed or behind an
    /// expanded file preview) must still disable its table's native highlight once it expands.
    func testHighlightRemoverCatchesTableAfterZeroWidthExpansion() throws {
        let app = AppModel()
        let state = ExpandableState()
        let sessions = [
            makeSession(id: "s1", title: "First session", running: false),
            makeSession(id: "s2", title: "Second session", running: false),
        ]
        app.selectedAgentSessionID = "s1"

        let size = NSSize(width: 360, height: 320)
        let host = NSHostingView(rootView: ExpandableHarness(state: state, sessions: sessions).environment(app))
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
        pumpRunLoop(0.2)

        state.expanded = true
        host.layoutSubtreeIfNeeded()
        pumpRunLoop(0.25)

        let table = try XCTUnwrap(firstTableView(in: host), "Expanded List should host an NSTableView")
        XCTAssertEqual(table.selectionHighlightStyle, .none, "TableHighlightRemover must configure table once frame becomes non-zero")
    }

    /// Regression test: if SwiftUI or AppKit ever resets `selectionHighlightStyle` away from `.none`,
    /// `TableHighlightRemover` restores `.none` immediately on the table and its row views.
    func testHighlightRemoverRestoresNoneIfSelectionHighlightStyleResets() throws {
        let app = AppModel()
        let sessions = [
            makeSession(id: "s1", title: "First session", running: false),
            makeSession(id: "s2", title: "Second session", running: false),
        ]
        app.selectedAgentSessionID = "s1"

        let size = NSSize(width: 360, height: 320)
        let host = NSHostingView(rootView: HarnessList(sessions: sessions, usePlainSessionRow: false).environment(app))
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

        let table = try XCTUnwrap(firstTableView(in: host))
        XCTAssertEqual(table.selectionHighlightStyle, .none)

        table.selectionHighlightStyle = .regular
        XCTAssertEqual(table.selectionHighlightStyle, .none, "KVO guard must restore .none immediately on reset")
        if let rowView = table.rowView(atRow: 1, makeIfNecessary: false) {
            XCTAssertEqual(rowView.selectionHighlightStyle, .none, "Existing row views must also stay .none")
        }
    }
}
