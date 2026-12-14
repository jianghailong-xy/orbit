import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Regression test for macOS session list section headers (`TitledListSection`):
/// Pinned (and date) headings must scroll away with their rows just like on web instead of
/// sticking to the top of the `NSTableView` as floating AppKit group rows.
@MainActor
final class MacSessionSectionHeaderScrollTests: XCTestCase {
    private func makeSession(id: String, title: String) -> Session {
        let iso = "2026-12-08T04:10:00Z"
        return Session(
            id: id,
            title: title,
            status: .awaitingInput,
            runState: .awaitingInput,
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

    @Observable
    fileprivate final class FoldModel {
        var pinnedCollapsed = false
    }

    private struct HarnessList: View {
        @Environment(AppModel.self) private var app
        let pinned: [Session]
        let today: [Session]
        let fold: FoldModel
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
                    ForEach(fold.pinnedCollapsed ? [] : pinned) { session in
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
                } title: {
                    Button {
                        fold.pinnedCollapsed.toggle()
                    } label: {
                        HStack {
                            Text("Pinned").textCase(nil)
                            Spacer()
                            Image(systemName: "chevron.right")
                                .rotationEffect(.degrees(fold.pinnedCollapsed ? 0 : 90))
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }

                TitledListSection {
                    ForEach(today) { session in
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
                } title: {
                    Text("Today").textCase(nil)
                }
            }
            .orbitRevealSurface()
            .orbitListSelectionByRows()
            .listStyle(.plain)
            .environment(\.orbitListRowHorizontalInset, OrbitTokens.Space.sessionColGutter)
            .background(OrbitTokens.Palette.bgBase)
            .environment(\.colorScheme, .light)
            .environment(\.liveRowCues, false)
        }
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

    func testPinnedHeaderDoesNotStickToTopWhenScrolling() throws {
        let app = AppModel()
        let fold = FoldModel()
        let pinned = (1...6).map { makeSession(id: "p\($0)", title: "Pinned session \($0)") }
        let today = (1...3).map { makeSession(id: "t\($0)", title: "Today session \($0)") }
        app.selectedAgentSessionID = "p1"

        let size = NSSize(width: 340, height: 240)
        let host = NSHostingView(rootView: HarnessList(pinned: pinned, today: today, fold: fold).environment(app))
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
        RunLoop.main.run(until: Date().addingTimeInterval(0.25))

        let table = try XCTUnwrap(firstTableView(in: host), "List should host an NSTableView")
        let clipView = try XCTUnwrap(table.enclosingScrollView?.contentView, "NSTableView should have an enclosing clip view")
        XCTAssertEqual(table.numberOfRows, 11, "2 section title rows + 9 session rows (no implicit AppKit group rows)")

        // Before scrolling, row 0 ("Pinned") is a normal non-selectable row, not a floating AppKit group row.
        let initialRow0 = try XCTUnwrap(table.rowView(atRow: 0, makeIfNecessary: false), "Pinned row should be visible at top")
        XCTAssertFalse(initialRow0.isGroupRowStyle, "Pinned title row must not be a floating AppKit group row")
        if let shouldSelect = table.delegate?.tableView?(table, shouldSelectRow: 0) {
            XCTAssertFalse(shouldSelect, "Pinned title row must remain non-selectable")
        }

        // Scroll past the first several pinned sessions.
        table.scroll(NSPoint(x: 0, y: 180))
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))

        let row0Rect = table.rect(ofRow: 0)
        XCTAssertGreaterThan(table.visibleRect.minY, row0Rect.maxY,
                             "Pinned title row should scroll out above the visible rect")

        // Confirm no group-style row view is floating at the top of the table.
        let floatingGroupRows = table.subviews
            .compactMap { $0 as? NSTableRowView }
            .filter { $0.isGroupRowStyle }
        XCTAssertTrue(floatingGroupRows.isEmpty, "No floating AppKit group row should stick over scrolled sessions")

        // If row 0 is still materialized, its actual view frame must have moved above the clip view's top edge.
        if let scrolledRow0 = table.rowView(atRow: 0, makeIfNecessary: false) {
            let frameInClip = clipView.convert(scrolledRow0.frame, from: table)
            XCTAssertLessThanOrEqual(frameInClip.maxY, clipView.bounds.minY + 1,
                                     "Pinned title row view must not remain pinned at the top of the clip view")
        }

        // Folding Pinned removes its 6 rows while keeping the Pinned and Today title rows.
        fold.pinnedCollapsed = true
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertEqual(table.numberOfRows, 5, "Folding Pinned leaves 2 section title rows + 3 Today rows")
    }
}
