import Foundation

/// A workspace entry in the new-session place picker, carrying its folders and a quiet machine label
/// when another workspace shares the same name.
public struct NewSessionPlaceWorkspace: Equatable, Sendable, Identifiable, Hashable {
    public let id: String
    public let name: String
    /// The runner's display name when known (never a raw runner id). Used both for search matching
    /// and — when `showMachineName` is true — to tell same-named workspaces apart.
    public let machineName: String?
    /// True when two or more workspaces share this name and `machineName` is known.
    public let showMachineName: Bool
    public let folders: [SessionFolder]
    public let isCurrent: Bool

    public init(id: String, name: String, machineName: String? = nil, showMachineName: Bool = false,
                folders: [SessionFolder] = [], isCurrent: Bool = false) {
        self.id = id
        self.name = name
        self.machineName = machineName
        self.showMachineName = showMachineName
        self.folders = folders
        self.isCurrent = isCurrent
    }

    /// The machine name shown as a subtle disambiguator, or nil when the workspace name is unique.
    public var disambiguator: String? {
        showMachineName ? machineName : nil
    }
}

/// A folder hit in the place picker's search results, carrying the workspace it belongs to.
public struct NewSessionPlaceFolderHit: Equatable, Sendable, Identifiable {
    public let id: String
    public let workspaceID: String
    public let workspaceName: String
    /// Shown beside `workspaceName` when two workspaces share that name.
    public let machineName: String?
    public let folder: SessionFolder
    public let isCurrent: Bool

    public init(workspaceID: String, workspaceName: String, machineName: String? = nil,
                folder: SessionFolder, isCurrent: Bool = false) {
        self.id = folder.id
        self.workspaceID = workspaceID
        self.workspaceName = workspaceName
        self.machineName = machineName
        self.folder = folder
        self.isCurrent = isCurrent
    }

    /// Context caption rendered beside a matching folder (`in <workspace>` or `in <workspace> · <machine>`).
    public var locationCaption: String {
        if let machineName, !machineName.isEmpty {
            return "in \(workspaceName) · \(machineName)"
        }
        return "in \(workspaceName)"
    }
}

/// A concrete destination chosen from the place picker.
public struct NewSessionPlacePick: Equatable, Sendable {
    public let workspaceID: String
    public let folderID: String?

    public init(workspaceID: String, folderID: String?) {
        self.workspaceID = workspaceID
        self.folderID = folderID
    }
}

/// Search matches across both workspaces and folders (matching web's `PlacePill`).
public struct NewSessionPlaceSearchResults: Equatable, Sendable {
    public let workspaces: [NewSessionPlaceWorkspace]
    public let folders: [NewSessionPlaceFolderHit]

    public init(workspaces: [NewSessionPlaceWorkspace], folders: [NewSessionPlaceFolderHit]) {
        self.workspaces = workspaces
        self.folders = folders
    }

    public var isEmpty: Bool { workspaces.isEmpty && folders.isEmpty }

    /// The top match selected when the user presses Return in the search field.
    public var firstPick: NewSessionPlacePick? {
        if let ws = workspaces.first {
            return NewSessionPlacePick(workspaceID: ws.id, folderID: nil)
        }
        if let hit = folders.first {
            return NewSessionPlacePick(workspaceID: hit.workspaceID, folderID: hit.folder.id)
        }
        return nil
    }
}

/// Pure ordering, disambiguation, and search logic for the new-session place picker (`NewSessionView.placePill`).
public enum NewSessionPlaceLogic {
    /// Orders the current workspace first, then the remaining workspaces in sidebar order,
    /// attaching each workspace's folders and marking duplicate names so same-named workspaces on
    /// different machines can be told apart.
    public static func orderedWorkspaces(
        current: Agent,
        all: [Agent],
        folders: [SessionFolder],
        runnerNames: [String: String] = [:]
    ) -> [NewSessionPlaceWorkspace] {
        var seenIDs = Set<String>()
        var ordered: [Agent] = []
        for agent in [current] + all where seenIDs.insert(agent.id).inserted {
            ordered.append(agent)
        }

        var nameCounts: [String: Int] = [:]
        for agent in ordered {
            let key = agent.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            nameCounts[key, default: 0] += 1
        }

        var foldersByWorkspace: [String: [SessionFolder]] = [:]
        for folder in folders {
            foldersByWorkspace[folder.workspaceId, default: []].append(folder)
        }

        return ordered.map { agent in
            let key = agent.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let rawMachine = agent.runnerId.flatMap { runnerNames[$0] }?.trimmingCharacters(in: .whitespacesAndNewlines)
            let machineName = (rawMachine?.isEmpty == false) ? rawMachine : nil
            let isDuplicate = (nameCounts[key] ?? 0) > 1
            return NewSessionPlaceWorkspace(
                id: agent.id,
                name: agent.name,
                machineName: machineName,
                showMachineName: isDuplicate && machineName != nil,
                folders: foldersByWorkspace[agent.id] ?? [],
                isCurrent: agent.id == current.id
            )
        }
    }

    /// True when at least one workspace has a folder — determines whether the macOS popover shows
    /// its dedicated folder column.
    public static func hasAnyFolders(_ workspaces: [NewSessionPlaceWorkspace]) -> Bool {
        workspaces.contains { !$0.folders.isEmpty }
    }

    /// Searches both workspaces (by name or machine name) and folders (by folder name), keeping
    /// current-workspace order.
    public static func search(
        query: String,
        workspaces: [NewSessionPlaceWorkspace],
        currentWorkspaceID: String,
        currentFolderID: String?
    ) -> NewSessionPlaceSearchResults {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !needle.isEmpty else {
            return NewSessionPlaceSearchResults(workspaces: workspaces, folders: [])
        }

        let wsHits = workspaces.filter { ws in
            ws.name.lowercased().contains(needle)
                || (ws.machineName?.lowercased().contains(needle) == true)
        }

        var folderHits: [NewSessionPlaceFolderHit] = []
        for ws in workspaces {
            for folder in ws.folders where folder.name.lowercased().contains(needle) {
                folderHits.append(NewSessionPlaceFolderHit(
                    workspaceID: ws.id,
                    workspaceName: ws.name,
                    machineName: ws.disambiguator,
                    folder: folder,
                    isCurrent: ws.id == currentWorkspaceID && folder.id == currentFolderID
                ))
            }
        }

        return NewSessionPlaceSearchResults(workspaces: wsHits, folders: folderHits)
    }

    /// Whether hovering a workspace row in the macOS two-column popover should update the right-hand
    /// folder column. Only folder-bearing workspaces take over on hover so moving the pointer
    /// diagonally across a folderless row toward the right column never wipes the open folder list.
    public static func hoveredInspectedWorkspaceID(
        current inspectedID: String,
        hovering workspace: NewSessionPlaceWorkspace
    ) -> String {
        workspace.folders.isEmpty ? inspectedID : workspace.id
    }
}
