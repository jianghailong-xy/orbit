import Foundation

/// Direction of a one-row keyboard step (`↑` / `↓` in the session list, `⌘↑` / `⌘↓` in the
/// workspace rail).
public enum StepDirection: Int, Equatable, Sendable {
    case previous = -1
    case next = 1
}

/// Snapshot of an editable text input's caret and IME state, used to decide whether `⌘↑` / `⌘↓`
/// belongs to the text field (moving the caret to the start or end) or steps the open workspace.
public struct EditableTextCaret: Equatable, Sendable {
    public let textLength: Int
    public let selectionLocation: Int
    public let selectionLength: Int
    public let hasMarkedText: Bool

    public init(textLength: Int, selectionLocation: Int, selectionLength: Int, hasMarkedText: Bool = false) {
        self.textLength = textLength
        self.selectionLocation = selectionLocation
        self.selectionLength = selectionLength
        self.hasMarkedText = hasMarkedText
    }
}

/// Pure keyboard-stepping rules for the macOS workspace rail (`⌘↑` / `⌘↓`) and session list
/// (`↑` / `↓`), mirroring web's `TasksSidePanel.workspaceStepDirection` and `WorkspaceView.stepSession`.
public enum KeyboardStepLogic {
    /// Whether `⌘↑` / `⌘↓` may step the open workspace while an editable text field has focus.
    ///
    /// On macOS, `⌘↑` and `⌘↓` jump the caret to the beginning or end of the text, so the field
    /// keeps the chord until the caret has nowhere further to move in that direction (and while a
    /// selection or IME composition is active). An empty field is at both ends.
    public static func allowsWorkspaceStepInTextField(
        direction: StepDirection,
        caret: EditableTextCaret
    ) -> Bool {
        guard !caret.hasMarkedText, caret.selectionLength == 0 else { return false }
        let edge = direction == .next ? caret.textLength : 0
        return caret.selectionLocation == edge
    }

    /// The workspace id one step before or after `currentID` in `orderedIDs` (sidebar order), or
    /// `nil` when `currentID` is absent or already at the list boundary (stops at the ends without
    /// wrapping).
    public static func nextWorkspaceID(
        orderedIDs: [String],
        currentID: String?,
        direction: StepDirection
    ) -> String? {
        guard let currentID, !orderedIDs.isEmpty else { return nil }
        let currentKey = PublicID.storageKey(currentID)
        guard let index = orderedIDs.firstIndex(where: { $0 == currentID || PublicID.storageKey($0) == currentKey }) else {
            return nil
        }
        let next = index + direction.rawValue
        guard orderedIDs.indices.contains(next) else { return nil }
        return orderedIDs[next]
    }

    /// Session row ids currently visible in the session list, in display order, omitting sections
    /// folded to their headers (`Pinned` and `Needs you`).
    public static func visibleSessionIDs(
        sections: [SessionTimeSection],
        pinnedCollapsed: Bool,
        needsYouCollapsed: Bool
    ) -> [String] {
        sections.flatMap { section -> [String] in
            if section.title == "Pinned" && pinnedCollapsed { return [] }
            if section.title == "Needs you" && needsYouCollapsed { return [] }
            return section.sessions.map(\.id)
        }
    }

    /// Resolves which row id in `orderedIDs` represents the currently open session: the session
    /// itself when listed directly, or its project row (keyed by `projectId` in `timeSections`)
    /// when a project's coordinator or member is open beside the workspace's list.
    public static func currentSessionRowID(
        selectedSessionID: String?,
        orderedIDs: [String],
        selectedProjectID: String?,
        projectCoordinatorIDsByProject: [String: String] = [:]
    ) -> String? {
        guard let selectedSessionID else { return nil }
        let selectedKey = PublicID.storageKey(selectedSessionID)
        if let direct = orderedIDs.first(where: { $0 == selectedSessionID || PublicID.storageKey($0) == selectedKey }) {
            return direct
        }
        if let selectedProjectID {
            let projectKey = PublicID.storageKey(selectedProjectID)
            if let projectRow = orderedIDs.first(where: { $0 == selectedProjectID || PublicID.storageKey($0) == projectKey }) {
                return projectRow
            }
        }
        if let projectID = projectCoordinatorIDsByProject.first(where: {
            $0.value == selectedSessionID || PublicID.storageKey($0.value) == selectedKey
        })?.key {
            let projectKey = PublicID.storageKey(projectID)
            return orderedIDs.first(where: { $0 == projectID || PublicID.storageKey($0) == projectKey })
        }
        return nil
    }

    /// The session row id one step before or after `currentID` in `orderedIDs`, stopping at the
    /// ends. With nothing selected, `.next` (`↓`) enters from the top and `.previous` (`↑`) enters
    /// from the bottom — except in Trash with nothing open, which is a no-op (matching web).
    public static func nextSessionID(
        orderedIDs: [String],
        currentID: String?,
        direction: StepDirection,
        view: SessionView
    ) -> String? {
        guard !orderedIDs.isEmpty else { return nil }
        if currentID == nil {
            if view == .trash { return nil }
            return direction == .next ? orderedIDs.first : orderedIDs.last
        }
        let currentKey = PublicID.storageKey(currentID!)
        guard let index = orderedIDs.firstIndex(where: { $0 == currentID || PublicID.storageKey($0) == currentKey }) else {
            if view == .trash { return nil }
            return direction == .next ? orderedIDs.first : orderedIDs.last
        }
        let next = index + direction.rawValue
        guard orderedIDs.indices.contains(next) else { return nil }
        return orderedIDs[next]
    }

    /// The session to open once `leavingID` leaves the list (completed or moved to Trash): the row
    /// below it, else the one above — web's `WorkspaceView.leaveIfOpen`. Nil when it isn't listed
    /// or was the only row, which leaves the caller to fall back to the new session page.
    public static func sessionAfterLeaving(_ leavingID: String, orderedIDs: [String]) -> String? {
        let key = PublicID.storageKey(leavingID)
        guard let index = orderedIDs.firstIndex(where: { $0 == leavingID || PublicID.storageKey($0) == key }) else {
            return nil
        }
        if orderedIDs.indices.contains(index + 1) { return orderedIDs[index + 1] }
        if index > 0 { return orderedIDs[index - 1] }
        return nil
    }
}
