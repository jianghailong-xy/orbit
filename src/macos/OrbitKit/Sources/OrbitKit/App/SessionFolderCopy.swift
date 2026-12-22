import Foundation

/// The words the folder rows and folder pages say (docs/session-folders-move-design.md §3.3–3.4):
/// the two management entries a folder offers, the delete confirmation, and what a refused create,
/// rename or delete tells you. OrbitKit owns them so the entry points that ask the same question —
/// a folder row's long-press menu and a folder page's ⋯ — ask it in the same words, and so the
/// sentences can be read (and tested) without a device.
public enum SessionFolderCopy {
    // MARK: the management entries

    /// Long-press a folder row (or open a folder page's ⋯) and these are what it offers.
    public static let newSession = "New Session"
    public static let pin = "Pin"
    public static let unpin = "Unpin"
    public static let rename = "Rename…"
    public static let delete = "Delete Folder…"
    /// Short button labels for swipe actions (no ellipsis, matching session swipe buttons).
    public static let newSessionSwipe = "New"
    public static let renameSwipe = "Rename"
    public static let deleteSwipe = "Delete"
    /// Rich 2-line folder row preview copy.
    public static let emptyPreview = "No sessions"
    public static let needsYouPreview = "Needs you"
    /// A folder opened in place on the Mac's list (web `FolderPreviewRows`).
    public static let loadFailed = "Couldn’t load sessions."
    public static let tryAgain = "Try again"
    public static func showAll(_ count: Int) -> String { "Show all \(count)" }
    public static func toggle(_ name: String, expanded: Bool) -> String { "\(expanded ? "Collapse" : "Expand") \(name)" }
    /// The list's ≡ menu, where a folder is made without moving a session into it. The Move panel
    /// offers the same entry under `SessionMoveCopy.newFolder`; this is that spelling. Its prompt
    /// and its refusal are the panel's too (`SessionMoveCopy`); only the message differs, since no
    /// session goes in with this one.
    public static let newFolder = SessionMoveCopy.newFolder
    public static let newFolderMessage = "It appears at the top of this list."
    /// Under Trash in a folder page's ≡ menu: Trash has no folders, so picking it leaves the folder
    /// for the workspace's Trash (docs/mocks/ios-folder-page-scope, web's rule).
    public static let trashLeaves = "Opens the workspace’s Trash"

    // MARK: Rename…

    public static let renameTitle = "Rename Folder"
    /// Under a name edited in place (web `FOLDER_COPY.editHint`); the Mac's schedule title is one.
    public static let editHint = "Enter to save · Esc to cancel"
    public static let namePlaceholder = "Name"
    public static let save = "Save"
    public static let cancel = "Cancel"

    /// Rename… raised when the server refused the new name; `renameFailure` is why.
    public static let couldNotRename = "Couldn’t Rename Folder"

    /// Why a folder wasn't renamed, in one sentence. A name its workspace already has is refused
    /// with a 409 (the server's `UNIQUE (workspace_id, name)`) and said in so many words, as the
    /// Move panel says it; anything else is the server's own reason.
    public static func renameFailure(_ error: Error, name: String, workspace: String) -> String {
        if case APIError.http(let status, _) = error, status == 409 {
            return "There’s already a folder named “\(name)” in \(workspace). Choose another name."
        }
        return "The folder couldn’t be renamed: \(APIClient.failureReason(error))."
    }

    // MARK: Delete Folder…

    /// The confirmation's title: which folder is about to go (§3.4 — `Delete “<name>”?`).
    public static func deleteTitle(_ name: String) -> String { "Delete “\(name)”?" }

    /// The confirmation's body: what happens to what is inside it — nothing is deleted, the
    /// sessions go back to the list (§3.4). It names no number: the list that asks counts only the
    /// sessions in its own scope (Open or Completed), while every session filed in the folder goes
    /// back to the list.
    public static let deleteMessage = "Its sessions move back to the list. No session is deleted."

    /// The confirmation's confirm button — Delete Folder…'s own words, so the button and the entry
    /// that raised it read alike.
    public static let deleteConfirm = "Delete"

    /// Delete Folder… raised when the server refused; `deleteFailure` is why.
    public static let couldNotDelete = "Couldn’t Delete Folder"
    public static let ok = "OK"

    /// Why a folder wasn't deleted, in one sentence — the server's own reason.
    public static func deleteFailure(_ error: Error) -> String {
        "The folder couldn’t be deleted: \(APIClient.failureReason(error))."
    }
}
