#if os(macOS)
import AppKit
import SwiftUI
import OrbitKit

/// Holds an open folder's row under the session list's head while its rows scroll past, as the web's
/// sticky row does. A `List` can't: its section headers are AppKit's floating group rows, which stay up
/// until the next header, so the last folder would stay over the sessions in no folder.
///
/// The list says which table rows each open folder takes (`rows`); the scroll view says where they are.
@Observable
@MainActor
final class MacPinnedFolder {
    /// An open folder's table rows: its own, then the ones under it.
    struct Rows: Equatable {
        let folderID: String
        let range: ClosedRange<Int>
    }

    private(set) var held: PinnedFolder?
    /// What a scroll bar that always shows takes from the list's rows, at their trailing edge.
    private(set) var scrollerWidth: CGFloat = 0
    @ObservationIgnored fileprivate var rows: [Rows] = []
    /// The row ids of the list's folder block, whose places in it are their rows in the table.
    @ObservationIgnored fileprivate var rowIDs: [String] = []
    @ObservationIgnored fileprivate weak var scrollView: NSScrollView?
    /// A view along the head's bottom edge.
    @ObservationIgnored fileprivate weak var edge: NSView?

    private var rowHeight: CGFloat { OrbitTokens.ListRow.folderHeight }

    /// The table, and where in it the list comes out from under its head.
    private var place: (table: NSTableView, line: CGFloat)? {
        guard let table = scrollView?.documentView as? NSTableView, let edge, edge.window != nil,
              edge.window === table.window, let last = rows.last, last.range.upperBound < table.numberOfRows else { return nil }
        let bottom = NSPoint(x: 0, y: edge.isFlipped ? edge.bounds.maxY : edge.bounds.minY)
        return (table, table.convert(edge.convert(bottom, to: nil), from: nil).y)
    }

    /// The top of a folder's own row, below any space the first one leaves.
    private func top(_ folder: Rows, in table: NSTableView) -> CGFloat {
        table.rect(ofRow: folder.range.lowerBound).maxY - rowHeight
    }

    fileprivate func update() {
        let next = place.flatMap { place in
            PinnedFolder.held(rows.map {
                PinnedFolder.Span(folderID: $0.folderID, top: top($0, in: place.table),
                                  bottom: place.table.rect(ofRow: $0.range.upperBound).maxY)
            }, line: place.line, rowHeight: rowHeight)
        }
        if next != held { held = next }
        let width = scrollView.map { max(0, $0.bounds.width - $0.contentView.frame.maxX) } ?? 0
        if width != scrollerWidth { scrollerWidth = width }
    }

    /// Scroll a held folder's own row back under the head, before it closes: its rows go from under it,
    /// and the list stays where the folder is.
    func showOwnRow(of folderID: String) {
        guard held?.folderID == folderID, let place, let folder = rows.first(where: { $0.folderID == folderID }) else { return }
        scroll(by: top(folder, in: place.table) - place.line)
    }

    /// Scroll a row the keyboard stepped onto clear of its folder's held row (the web's `scroll-margin-top`).
    func clear(rowID: String) {
        guard let place, let index = rowIDs.firstIndex(of: rowID),
              rows.contains(where: { $0.range.contains(index) }) else { return }
        let hidden = place.line + rowHeight - place.table.rect(ofRow: index).minY
        if hidden > 0 { scroll(by: -hidden) }
    }

    private func scroll(by distance: CGFloat) {
        guard let scrollView else { return }
        let offset = MacScrollPositionLogic.offsetFromTop(in: scrollView) + distance
        MacScrollPositionLogic.restoreOffsetFromTop(offset, in: scrollView)
        update()
    }
}

/// Behind the list: finds its scroll view and follows its scrolling and its size.
struct MacPinnedFolderHost: NSViewRepresentable {
    let pinned: MacPinnedFolder
    let rows: [MacPinnedFolder.Rows]
    let rowIDs: [String]

    func makeNSView(context: Context) -> Host { Host(pinned: pinned) }

    func updateNSView(_ host: Host, context: Context) {
        pinned.rows = rows
        pinned.rowIDs = rowIDs
        // After the table has taken the same change, and never while SwiftUI is updating.
        DispatchQueue.main.async { [weak host] in host?.refresh() }
    }

    static func dismantleNSView(_ host: Host, coordinator: ()) { host.stop() }

    final class Host: NSView {
        private let pinned: MacPinnedFolder
        private var observers: [NSObjectProtocol] = []
        private weak var observedDocument: NSView?

        init(pinned: MacPinnedFolder) {
            self.pinned = pinned
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not used") }

        deinit { observers.forEach(NotificationCenter.default.removeObserver) }

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window == nil { stop() } else { DispatchQueue.main.async { [weak self] in self?.refresh() } }
        }

        override func layout() {
            super.layout()
            DispatchQueue.main.async { [weak self] in self?.refresh() }
        }

        func refresh() {
            guard let window else { return }
            if let current = pinned.scrollView,
               !MacHostedViewLocator.isUsable(current, in: window) || current.documentView !== observedDocument {
                stop()
            }
            if observers.isEmpty, let found = MacHostedViewLocator.matchingScrollView(for: self), let document = found.documentView {
                pinned.scrollView = found
                observedDocument = document
                found.contentView.postsBoundsChangedNotifications = true
                document.postsFrameChangedNotifications = true
                observers = [(NSView.boundsDidChangeNotification, found.contentView as NSView),
                             (NSView.frameDidChangeNotification, document)].map { name, view in
                    NotificationCenter.default.addObserver(forName: name, object: view, queue: .main) { [weak pinned] _ in
                        MainActor.assumeIsolated { pinned?.update() }
                    }
                }
            }
            pinned.update()
        }

        func stop() {
            observers.forEach(NotificationCenter.default.removeObserver)
            observers = []
            observedDocument = nil
            pinned.scrollView = nil
        }
    }
}

/// Along the head's bottom edge: where the held row hangs from, whatever the head's height.
struct MacPinnedFolderEdge: NSViewRepresentable {
    let pinned: MacPinnedFolder

    func makeNSView(context: Context) -> Edge { Edge(pinned: pinned) }
    func updateNSView(_ edge: Edge, context: Context) {}

    final class Edge: NSView {
        private let pinned: MacPinnedFolder

        init(pinned: MacPinnedFolder) {
            self.pinned = pinned
            super.init(frame: .zero)
            pinned.edge = self
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not used") }

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func setFrameOrigin(_ origin: NSPoint) {
            super.setFrameOrigin(origin)
            DispatchQueue.main.async { [weak pinned] in pinned?.update() }
        }
    }
}

/// The held row, hung from the head's bottom edge and behind the head, so its folder's end pushes it up under it.
/// A view of its own, so that scrolling redraws this and not the list.
struct MacPinnedFolderRow<Row: View>: View {
    let pinned: MacPinnedFolder
    @ViewBuilder let row: (String) -> Row

    var body: some View {
        if let held = pinned.held {
            row(held.folderID)
                .id(held.folderID)
                .environment(\.folderRowPinned, true)
                .padding(.horizontal, OrbitTokens.Space.sessionColGutter)
                .background(OrbitTokens.Palette.bgBase)
                .padding(.trailing, pinned.scrollerWidth)
                .offset(y: held.offset)
                // The list's own row is the one VoiceOver reads.
                .accessibilityHidden(true)
        }
    }
}
#endif
