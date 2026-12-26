import Foundation

/// One row of the Move panel's folder group (docs/session-folders-move-design.md §4): a place in the
/// session's own workspace it can be filed — No Folder, or one of the workspace's folders.
public struct SessionMoveFolderOption: Identifiable, Equatable, Sendable {
    /// The folder, or nil for No Folder: in no folder, back in the workspace's list.
    public let folder: SessionFolder?
    /// How many of the list's sessions are in the folder; nil on No Folder, which counts nothing.
    public let sessionCount: Int?
    /// The session is filed here now — the row the panel ticks.
    public let isCurrent: Bool

    /// The folder's id; empty for No Folder, which no folder's id can be.
    public var id: String { folder?.id ?? "" }

    public init(folder: SessionFolder?, sessionCount: Int?, isCurrent: Bool) {
        self.folder = folder
        self.sessionCount = sessionCount
        self.isCurrent = isCurrent
    }
}

/// What the Move panel's folder group offers. Pure, so its rows and its tick are tested here rather
/// than on a device.
public enum SessionMoveLogic {
    /// No Folder, then every folder of `workspaceID` by name — the empty ones too, whichever scope the
    /// list shows, since any of them can take the session — each with how many of `listed` (the list
    /// the row was moved from) are in it, as the list's own folder rows count them.
    ///
    /// The session is read as `listed` has it now, so a move made while the panel was away is where
    /// the tick goes. Its folder is ticked; one that isn't among the workspace's folders (deleted
    /// since the row was read) ticks No Folder, which is where the list shows such a session
    /// (`SessionFolderGrouping.listing`).
    ///
    /// `folderCounts` are the server's tallies for the workspace's list (its first listing page's
    /// `folders`, `[SessionListingPage].folderCounts`), given when that list is read as pages
    /// (Completed and All). They are what its folder rows count, so they stand in for counting
    /// `listed`, which holds only the rows loaded so far; a folder they don't name counts none.
    public static func folderOptions(for session: Session, workspaceID: String,
                                     folders: [SessionFolder], listed: [Session],
                                     folderCounts: [String: Int]? = nil) -> [SessionMoveFolderOption] {
        let own = SessionFolderGrouping.byName(folders.filter { $0.workspaceId == workspaceID })
        let folderID = (listed.first { $0.id == session.id } ?? session).folderId
        let current = own.contains { $0.id == folderID } ? folderID : nil
        var counts: [String: Int] = folderCounts ?? [:]
        if folderCounts == nil {
            for row in listed {
                if let id = row.folderId { counts[id, default: 0] += 1 }
            }
        }
        return [SessionMoveFolderOption(folder: nil, sessionCount: nil, isCurrent: current == nil)]
            + own.map { SessionMoveFolderOption(folder: $0, sessionCount: counts[$0.id] ?? 0,
                                                isCurrent: $0.id == current) }
    }

    /// The name New Folder… asks the server for, as the server will store it: without the space
    /// around it. Nil for a name of spaces alone, which Create ignores, as Save ignores a blank title.
    public static func folderName(_ draft: String) -> String? {
        let name = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty ? nil : name
    }
}

/// The Move panel's words, and the toast a move leaves (docs/session-folders-move-design.md §4).
public enum SessionMoveCopy {
    /// The panel's words in one UI language, read from the shared catalog; the static members below are
    /// the English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var title: String { l10n.t(OrbitL10n.Sessions.folderMove) }
        public var done: String { l10n.t(OrbitL10n.Common.done) }
        public var noFolder: String { l10n.t(OrbitL10n.Sessions.folderNoFolder) }
        public var newFolder: String { l10n.t(OrbitL10n.Sessions.folderNewFolder) }
        public var newFolderTitle: String { l10n.t(OrbitL10n.Sessions.folderNewFolderTitle) }
        public var newFolderMessage: String { l10n.t(OrbitL10n.Sessions.folderNewFolderMovesInto) }
        public var folderNamePlaceholder: String { l10n.t(OrbitL10n.Sessions.folderNamePlaceholder) }
        public var create: String { l10n.t(OrbitL10n.Sessions.folderCreate) }
        public var cancel: String { l10n.t(OrbitL10n.Common.cancel) }
        public var couldNotCreate: String { l10n.t(OrbitL10n.Sessions.folderCouldNotCreate) }
        public var ok: String { l10n.t(OrbitL10n.Common.ok) }
        public var moveFailed: String { l10n.t(OrbitL10n.Sessions.folderMoveFailedShort) }
    }
    private static let en = Words(OrbitL10n(.en))

    public static var title: String { en.title }
    public static var done: String { en.done }
    public static var noFolder: String { en.noFolder }
    public static var newFolder: String { en.newFolder }

    /// The first group's header: the folders of the workspace the session is in.
    public static func folderGroup(workspace: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.folderFolderIn, ["workspace": .text(workspace)])
    }

    /// New Folder…'s system prompt.
    public static var newFolderTitle: String { en.newFolderTitle }
    public static var newFolderMessage: String { en.newFolderMessage }
    public static var folderNamePlaceholder: String { en.folderNamePlaceholder }
    public static var create: String { en.create }
    public static var cancel: String { en.cancel }

    /// The alert New Folder… raises when the folder wasn't created, over `createFailure`.
    public static var couldNotCreate: String { en.couldNotCreate }
    public static var ok: String { en.ok }

    /// Why the folder wasn't created, in one sentence. The server refuses a name its workspace
    /// already has with a 409, and that is said in so many words; anything else is the server's
    /// own reason (`APIClient.failureReason`).
    public static func createFailure(_ error: Error, name: String, workspace: String,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if case APIError.http(let status, _) = error, status == 409 {
            return l10n.t(OrbitL10n.Sessions.folderNameTaken, ["name": .text(name), "workspace": .text(workspace)])
        }
        return l10n.t(OrbitL10n.Sessions.folderCreateFailure, ["reason": .text(APIClient.failureReason(error))])
    }

    /// The toast once a move has gone through: the folder the session went to — or, moved to No
    /// Folder, the one it left.
    public static func moved(to destination: SessionFolder?, from origin: SessionFolder?,
                             l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let destination { return l10n.t(OrbitL10n.Sessions.folderMovedTo, ["folder": .text(destination.name)]) }
        if let origin { return l10n.t(OrbitL10n.Sessions.folderMovedOut, ["folder": .text(origin.name)]) }
        return l10n.t(OrbitL10n.Sessions.folderMovedOutOfFolder)
    }

    /// The toast when the server refused a move, which put the row back where it was.
    public static var moveFailed: String { en.moveFailed }
}
