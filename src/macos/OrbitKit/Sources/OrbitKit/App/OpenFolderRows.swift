import Foundation

/// The rows a folder opened in place shows under its row on the Mac's session list. Port of
/// `src/web/src/lib/sessionFolderPreview.ts`.
public enum OpenFolderRows {
    /// How many of a folder's rows show under it; with more than this, the last row is Show all.
    public static let cap = 8

    /// A folder's rows in the order they are shown: the ones waiting on you first, the rest in the
    /// folder page's order. A project's row is the session its entry is grouped by.
    public static func ordered(_ rows: [Session]) -> [Session] {
        rows.filter(NeedsYouLogic.isCounted) + rows.filter { !NeedsYouLogic.isCounted($0) }
    }

    /// The rows drawn, out of `ordered`. The open one is never cut off: past the cap it takes the last
    /// place. Nothing else moves, so opening a row doesn't move it under the pointer.
    public static func shown(_ ordered: [Session], selectedRowID: String?, cap: Int = cap) -> [Session] {
        let first = Array(ordered.prefix(cap))
        guard let selectedRowID, let open = ordered.dropFirst(cap).first(where: { $0.id == selectedRowID }) else {
            return first
        }
        return first.dropLast() + [open]
    }
}

/// The session list's rows in on-screen order, for opening the next one when the open session is
/// completed or moved to Trash (web `leaveIfOpen`).
public struct SessionLeaveOrder: Equatable, Sendable {
    /// Every loaded row of each folder open in place, the ones past the cap too: the row that slides
    /// into view as one leaves is the next.
    public var folders: [[String]]
    /// The rows drawn, top to bottom.
    public var visible: [String]

    public init(folders: [[String]] = [], visible: [String] = []) {
        self.folders = folders
        self.visible = visible
    }

    /// The session to open once `leavingID` leaves: its neighbour in its open folder while that has
    /// one, else its neighbour in the list.
    public func session(afterLeaving leavingID: String) -> String? {
        folders.lazy.compactMap { KeyboardStepLogic.sessionAfterLeaving(leavingID, orderedIDs: $0) }.first
            ?? KeyboardStepLogic.sessionAfterLeaving(leavingID, orderedIDs: visible)
    }
}

/// The row of a folder opened in place, held under the list's head while its own rows scroll past (the
/// web's `position: sticky` on `.session-folder-group.open > .session-folder-row`).
public struct PinnedFolder: Equatable, Sendable {
    /// Where an open folder stands in the list, in the list's own coordinates (downward).
    public struct Span: Equatable, Sendable {
        public let folderID: String
        /// The top of the folder's own row, and the end of the last row under it.
        public let top: Double
        public let bottom: Double

        public init(folderID: String, top: Double, bottom: Double) {
            self.folderID = folderID
            self.top = top
            self.bottom = bottom
        }
    }

    public let folderID: String
    /// How far the held row has been pushed up by its folder's end: 0, or less.
    public let offset: Double

    public init(folderID: String, offset: Double) {
        self.folderID = folderID
        self.offset = offset
    }

    /// The folder held at `line`, where the list comes out from under its head: the one whose row has
    /// gone above it while some of the folder is still below. Nil when none is, so the row is never drawn twice.
    public static func held(_ spans: [Span], line: Double, rowHeight: Double) -> PinnedFolder? {
        guard let span = spans.first(where: { $0.top < line - 0.5 && $0.bottom > line }) else { return nil }
        return PinnedFolder(folderID: span.folderID, offset: min(0, span.bottom - line - rowHeight))
    }
}
