import Foundation

/// The words the folder rows and folder pages say (docs/session-folders-move-design.md §3.3–3.4):
/// the two management entries a folder offers, the delete confirmation, and what a refused create,
/// rename or delete tells you. OrbitKit owns them so the entry points that ask the same question —
/// a folder row's long-press menu and a folder page's ⋯ — ask it in the same words, and so the
/// sentences can be read (and tested) without a device.
public enum SessionFolderCopy {
    /// The words in one UI language, read from the shared catalog; the static members below are the
    /// English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var newSession: String { l10n.t(OrbitL10n.Sessions.folderNewSession) }
        public var pin: String { l10n.t(OrbitL10n.Sessions.listPin) }
        public var unpin: String { l10n.t(OrbitL10n.Sessions.listUnpin) }
        public var rename: String { l10n.t(OrbitL10n.Sessions.listRename) }
        public var delete: String { l10n.t(OrbitL10n.Sessions.folderDelete) }
        public var newSessionSwipe: String { l10n.t(OrbitL10n.Sessions.listSwipeNew) }
        public var renameSwipe: String { l10n.t(OrbitL10n.Sessions.listSwipeRename) }
        public var deleteSwipe: String { l10n.t(OrbitL10n.Common.delete) }
        public var emptyPreview: String { l10n.t(OrbitL10n.Sessions.listNoSessions) }
        public var needsYouPreview: String { l10n.t(OrbitL10n.Common.needsYou) }
        public var newFolder: String { l10n.t(OrbitL10n.Sessions.folderNewFolder) }
        public var newFolderMessage: String { l10n.t(OrbitL10n.Sessions.folderNewFolderAppears) }
        public var trashLeaves: String { l10n.t(OrbitL10n.Sessions.folderTrashLeaves) }
        public var renameTitle: String { l10n.t(OrbitL10n.Sessions.folderRenameTitle) }
        public var editHint: String { l10n.t(OrbitL10n.Sessions.folderEditHint) }
        public var namePlaceholder: String { l10n.t(OrbitL10n.Sessions.folderNamePlaceholder) }
        public var save: String { l10n.t(OrbitL10n.Common.save) }
        public var cancel: String { l10n.t(OrbitL10n.Common.cancel) }
        public var couldNotRename: String { l10n.t(OrbitL10n.Sessions.folderCouldNotRename) }
        public var deleteMessage: String { l10n.t(OrbitL10n.Sessions.folderDeleteMessage) }
        public var deleteConfirm: String { l10n.t(OrbitL10n.Common.delete) }
        public var couldNotDelete: String { l10n.t(OrbitL10n.Sessions.folderCouldNotDelete) }
        public var ok: String { l10n.t(OrbitL10n.Common.ok) }
    }
    private static let en = Words(OrbitL10n(.en))

    // MARK: the management entries

    /// Long-press a folder row (or open a folder page's ⋯) and these are what it offers.
    public static var newSession: String { en.newSession }
    public static var pin: String { en.pin }
    public static var unpin: String { en.unpin }
    public static var rename: String { en.rename }
    public static var delete: String { en.delete }
    /// Short button labels for swipe actions (no ellipsis, matching session swipe buttons).
    public static var newSessionSwipe: String { en.newSessionSwipe }
    public static var renameSwipe: String { en.renameSwipe }
    public static var deleteSwipe: String { en.deleteSwipe }
    /// Rich 2-line folder row preview copy.
    public static var emptyPreview: String { en.emptyPreview }
    public static var needsYouPreview: String { en.needsYouPreview }
    /// A folder opened in place on the Mac's list (web `FolderPreviewRows`).
    public static func loadFailed(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(OrbitL10n.Sessions.folderLoadFailed) }
    public static func tryAgain(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(OrbitL10n.Drive.tryAgain) }
    public static func showAll(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(OrbitL10n.Sessions.folderShowAll, ["count": .number(count)]) }
    public static func toggle(_ name: String, expanded: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(expanded ? OrbitL10n.Sessions.folderCollapse : OrbitL10n.Sessions.folderExpand, ["name": .text(name)]) }
    /// The list's ≡ menu, where a folder is made without moving a session into it. The Move panel
    /// offers the same entry under `SessionMoveCopy.newFolder`; this is that spelling. Its prompt
    /// and its refusal are the panel's too (`SessionMoveCopy`); only the message differs, since no
    /// session goes in with this one.
    public static var newFolder: String { en.newFolder }
    public static var newFolderMessage: String { en.newFolderMessage }
    /// Under Trash in a folder page's ≡ menu: Trash has no folders, so picking it leaves the folder
    /// for the workspace's Trash (docs/mocks/ios-folder-page-scope, web's rule).
    public static var trashLeaves: String { en.trashLeaves }

    // MARK: Rename…

    public static var renameTitle: String { en.renameTitle }
    /// Under a name edited in place (web `FOLDER_COPY.editHint`); the Mac's schedule title is one.
    public static var editHint: String { en.editHint }
    public static var namePlaceholder: String { en.namePlaceholder }
    public static var save: String { en.save }
    public static var cancel: String { en.cancel }

    /// Rename… raised when the server refused the new name; `renameFailure` is why.
    public static var couldNotRename: String { en.couldNotRename }

    /// Why a folder wasn't renamed, in one sentence. A name its workspace already has is refused
    /// with a 409 (the server's `UNIQUE (workspace_id, name)`) and said in so many words, as the
    /// Move panel says it; anything else is the server's own reason.
    public static func renameFailure(_ error: Error, name: String, workspace: String,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if case APIError.http(let status, _) = error, status == 409 {
            return l10n.t(OrbitL10n.Sessions.folderNameTaken, ["name": .text(name), "workspace": .text(workspace)])
        }
        return l10n.t(OrbitL10n.Sessions.folderRenameFailure, ["reason": .text(APIClient.failureReason(error))])
    }

    // MARK: Delete Folder…

    /// The confirmation's title: which folder is about to go (§3.4 — `Delete “<name>”?`).
    public static func deleteTitle(_ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.folderDeleteTitle, ["name": .text(name)])
    }

    /// The confirmation's body: what happens to what is inside it — nothing is deleted, the
    /// sessions go back to the list (§3.4). It names no number: the list that asks counts only the
    /// sessions in its own scope (Open or Completed), while every session filed in the folder goes
    /// back to the list.
    public static var deleteMessage: String { en.deleteMessage }

    /// The confirmation's confirm button — Delete Folder…'s own words, so the button and the entry
    /// that raised it read alike.
    public static var deleteConfirm: String { en.deleteConfirm }

    /// Delete Folder… raised when the server refused; `deleteFailure` is why.
    public static var couldNotDelete: String { en.couldNotDelete }
    public static var ok: String { en.ok }

    /// Why a folder wasn't deleted, in one sentence — the server's own reason.
    public static func deleteFailure(_ error: Error, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.folderDeleteFailure, ["reason": .text(APIClient.failureReason(error))])
    }
}
