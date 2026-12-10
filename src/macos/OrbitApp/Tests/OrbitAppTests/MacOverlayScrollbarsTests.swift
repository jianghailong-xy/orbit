import AppKit
import SwiftUI
import XCTest
@testable import OrbitApp

@MainActor
final class MacOverlayScrollbarsTests: XCTestCase {
    func testOverlayScrollbarsEnforceOverlayStyleOnScrollViewsAndSwiftUIPanes() {
        MacOverlayScrollbars.install()
        // Installing twice must stay a safe no-op (never un-swizzle).
        MacOverlayScrollbars.install()

        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 420, height: 320),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        defer { window.orderOut(nil) }

        // 1. Direct NSScrollView (such as MonospaceOutputViewer's NSTextView scroller):
        // explicitly forcing `.legacy` must still resolve to `.overlay` with zero reserved gutter.
        let directScroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 300, height: 240))
        directScroll.hasVerticalScroller = true
        directScroll.hasHorizontalScroller = true
        directScroll.documentView = NSView(frame: NSRect(x: 0, y: 0, width: 600, height: 1200))
        directScroll.scrollerStyle = .legacy
        window.contentView = directScroll
        window.makeKeyAndOrderFront(nil)
        directScroll.tile()

        XCTAssertEqual(directScroll.scrollerStyle, .overlay)
        XCTAssertEqual(directScroll.verticalScroller?.scrollerStyle, .overlay)
        XCTAssertEqual(directScroll.horizontalScroller?.scrollerStyle, .overlay)
        XCTAssertEqual(directScroll.contentView.frame.width, directScroll.bounds.width, accuracy: 0.5)

        // 2. SwiftUI List, ScrollView, and hidden-indicator ScrollView (matching session list,
        // transcript/project drawer, and sidebar): every backing NSScrollView stays `.overlay`,
        // while `.scrollIndicators(.never)` keeps its vertical scroller hidden.
        let swiftUIView = HStack(spacing: 0) {
            ScrollView {
                VStack(spacing: 4) {
                    ForEach(0..<40, id: \.self) { i in Text("Sidebar \(i)").frame(maxWidth: .infinity) }
                }
            }
            .scrollIndicators(.never)
            .frame(width: 120)

            List(0..<40, id: \.self) { i in
                Text("Session \(i)")
            }
            .listStyle(.plain)
            .frame(width: 150)

            ScrollView {
                VStack(spacing: 4) {
                    ForEach(0..<40, id: \.self) { i in Text("Panel \(i)").frame(maxWidth: .infinity) }
                }
            }
            .frame(width: 150)
        }
        .frame(width: 420, height: 320)

        let host = NSHostingView(rootView: swiftUIView)
        host.frame = NSRect(x: 0, y: 0, width: 420, height: 320)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))

        let scrollViews = Self.allScrollViews(in: host)
        XCTAssertGreaterThanOrEqual(scrollViews.count, 3, "Expected backing NSScrollViews for sidebar, list, and panel")

        for scrollView in scrollViews {
            scrollView.scrollerStyle = .legacy
            scrollView.tile()
            XCTAssertEqual(scrollView.scrollerStyle, .overlay)
            XCTAssertEqual(scrollView.contentView.frame.width, scrollView.bounds.width, accuracy: 0.5)
        }

        // The hidden-indicator sidebar scroll view must keep its vertical scroller suppressed.
        let hiddenSidebarScroll = scrollViews.first { abs($0.bounds.width - 120) < 2 }
        XCTAssertNotNil(hiddenSidebarScroll)
        if let hiddenSidebarScroll {
            let verticalHidden = !hiddenSidebarScroll.hasVerticalScroller
                || (hiddenSidebarScroll.verticalScroller?.isHidden ?? true)
            XCTAssertTrue(verticalHidden, "Sidebar `.scrollIndicators(.never)` must stay hidden")
        }
    }

    private static func allScrollViews(in root: NSView) -> [NSScrollView] {
        var found: [NSScrollView] = []
        var queue = [root]
        while !queue.isEmpty {
            let view = queue.removeFirst()
            if let scroll = view as? NSScrollView {
                found.append(scroll)
            }
            queue.append(contentsOf: view.subviews)
        }
        return found
    }
}
