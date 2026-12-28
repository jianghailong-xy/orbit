import Foundation

/// One row of the Move panel's Move to Another Workspace group (docs/session-folders-move-design.md
/// §4, §5.2): a workspace the session could go to, and whether it can.
public struct SessionMoveTargetRow: Identifiable, Equatable, Sendable {
    public let target: SessionMoveTarget
    /// The row opens the workspace's page: the session can leave its workspace, and go to this one.
    public let isEnabled: Bool
    /// The grey line under the name: `<Provider> · <runner>`, `Runner offline`, or why the session
    /// can't go there, in the server's words.
    public let detail: String

    public var id: String { target.workspaceId }

    public init(target: SessionMoveTarget, isEnabled: Bool, detail: String) {
        self.target = target
        self.isEnabled = isEnabled
        self.detail = detail
    }
}

/// What the Move to Another Workspace group shows, and what its confirmation says. The server
/// decides whether the session can move and where (§5.4); this only puts its answer into rows and
/// sentences. Pure, so it is tested here rather than on a device.
public enum SessionWorkspaceMoveLogic {
    /// The group's rows, in the order the server lists the workspaces. A workspace the server gives
    /// a reason for is greyed with that reason; when the session itself can't move (`reason` on the
    /// whole answer) every row is greyed and the group says why under it (`groupReason`). An offline
    /// runner is no reason — the move only changes where the session belongs, and its next message
    /// waits for the runner — so that row stays open and says `Runner offline`.
    public static func rows(_ answer: SessionMoveTargets,
                            providerName: (String) -> String,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> [SessionMoveTargetRow] {
        answer.targets.map { target in
            let detail: String
            if let reason = target.reason {
                detail = reason
            } else if !target.runnerOnline {
                detail = SessionMoveCopy.Words(l10n).runnerOffline
            } else {
                detail = [providerName(target.provider), target.runnerName]
                    .compactMap { $0 }
                    .joined(separator: " · ")
            }
            return SessionMoveTargetRow(target: target,
                                        isEnabled: answer.reason == nil && target.reason == nil,
                                        detail: detail)
        }
    }

    /// Why the whole group is greyed — the session itself can't leave its workspace — or nil.
    public static func groupReason(_ answer: SessionMoveTargets) -> String? {
        answer.reason
    }

    /// The sentence under the group: why the session can't leave, or — for a project's coordinator
    /// that can — that the project's coordination goes with it.
    public static func groupFooter(_ answer: SessionMoveTargets,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        answer.reason ?? (answer.coordinates == nil ? nil : SessionMoveCopy.Words(l10n).coordinatorMoves)
    }

    /// The folders the session can be filed in on a workspace's page: the ones the server listed,
    /// and any made from the page since (New Folder…), by name as the list orders folders
    /// (`SessionFolderGrouping.byName`).
    public static func folders(of target: SessionMoveTarget,
                               adding made: [SessionMoveFolder]) -> [SessionMoveFolder] {
        let listed = Set(target.folders.map(\.id))
        return (target.folders + made.filter { !listed.contains($0.id) }).sorted { a, b in
            switch a.name.localizedStandardCompare(b.name) {
            case .orderedAscending: return true
            case .orderedDescending: return false
            case .orderedSame: return a.id < b.id
            }
        }
    }
}

/// The same group's words in one UI language; `SessionMoveCopy`'s static members are the English ones.
public extension SessionMoveCopy.Words {
    var anotherWorkspaceGroup: String { l10n.t(OrbitL10n.Sessions.folderAnotherWorkspace) }
    var runnerOffline: String { l10n.t(OrbitL10n.Common.runnerOffline) }
    var loadingWorkspaces: String { l10n.t(OrbitL10n.Sessions.folderLoadingWorkspaces) }
    var coordinatorMoves: String { l10n.t(OrbitL10n.Sessions.folderCoordinatorMoves) }
    var confirmAction: String { l10n.t(OrbitL10n.Sessions.folderMove) }
    var moving: String { l10n.t(OrbitL10n.Sessions.folderMoving) }
    var couldNotMove: String { l10n.t(OrbitL10n.Sessions.folderMoveFailed) }
}

/// The words of the Move panel's second group, its workspace pages and its confirmation (§4, §5.3).
public extension SessionMoveCopy {
    /// The second group's header.
    static var anotherWorkspaceGroup: String { Words(OrbitL10n(.en)).anotherWorkspaceGroup }
    /// A workspace whose runner is away: it can still be chosen.
    static var runnerOffline: String { Words(OrbitL10n(.en)).runnerOffline }
    /// The group while the server is asked.
    static var loadingWorkspaces: String { Words(OrbitL10n(.en)).loadingWorkspaces }

    /// Why the group couldn't be drawn.
    static func targetsFailed(_ error: Error, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.folderOtherWorkspacesFailed, ["reason": .text(APIClient.failureReason(error))])
    }

    /// The sentence under a workspace page's folders (mock 03 ①): the runner the session goes to and
    /// how the conversation comes along, the directory the agent works in, and an away runner.
    static func targetFooter(_ target: SessionMoveTarget, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var sentences: [String] = []
        switch target.conversation {
        case .continues:
            sentences.append(target.runnerName.map {
                l10n.t(OrbitL10n.Sessions.folderSameRunnerNamed, ["runner": .text($0)])
            } ?? l10n.t(OrbitL10n.Sessions.folderSameRunner))
        case .rebuilt:
            sentences.append(target.runnerName.map {
                l10n.t(OrbitL10n.Sessions.folderOtherRunnerNamed, ["runner": .text($0)])
            } ?? l10n.t(OrbitL10n.Sessions.folderOtherRunner))
        case .handedOver:
            if let name = target.runnerName { sentences.append(l10n.t(OrbitL10n.Sessions.folderRunsOn, ["runner": .text(name)])) }
            sentences.append(l10n.t(OrbitL10n.Sessions.folderHandedOver))
        case nil:
            if let name = target.runnerName { sentences.append(l10n.t(OrbitL10n.Sessions.folderRunsOn, ["runner": .text(name)])) }
        }
        if let workDir = target.workDir, !workDir.isEmpty {
            sentences.append(l10n.t(OrbitL10n.Sessions.folderWorksIn, ["folder": .text(workDir)]))
        }
        if !target.runnerOnline {
            sentences.append(target.runnerName.map {
                l10n.t(OrbitL10n.Sessions.folderRunnerOffline, ["runner": .text($0)])
            } ?? l10n.t(OrbitL10n.Sessions.folderTheRunnerOffline))
        }
        return sentences.joined(separator: " ")
    }

    /// After the session's title when it is a project's coordinator.
    static func coordinatorOf(_ project: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.folderCoordinatorOf, ["project": .text(project)])
    }
    /// Under Move to Another Workspace for a project's coordinator.
    static var coordinatorMoves: String { Words(OrbitL10n(.en)).coordinatorMoves }

    /// The line under the panel's title: the session's title, and the project it coordinates.
    static func sessionLine(_ title: String, _ answer: SessionMoveTargets?,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let coordinates = answer?.coordinates else { return title }
        return "\(title) · \(coordinatorOf(coordinates.title, l10n: l10n))"
    }

    /// The confirmation's title — the coordinator's own when the session is one.
    static func confirmTitle(_ target: SessionMoveTarget, _ answer: SessionMoveTargets? = nil,
                             l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(answer?.coordinates == nil ? OrbitL10n.Sessions.folderConfirmTitle
                   : OrbitL10n.Sessions.folderConfirmCoordinatorTitle, ["workspace": .text(target.name)])
    }

    /// What the agent keeps when another runner rebuilds Claude's own conversation (web `MOVE_REBUILT`).
    static var rebuilt: String { OrbitL10n(.en).t(OrbitL10n.Sessions.folderConfirmSummarized) }
    /// What the agent keeps when its engine starts a new conversation led by Orbit's handoff (web `MOVE_HANDED_OVER`).
    static var handedOver: String { OrbitL10n(.en).t(OrbitL10n.Sessions.folderConfirmHandedOver) }

    /// The confirmation's body, put together as §5.3 says: the conversation goes, what the agent keeps
    /// of it when it is rebuilt or handed over, the changes stay on their branch in the
    /// old workspace — named with how many aren't merged yet when some aren't — and, for a project's
    /// coordinator still held, where Orbit's updates wait once the move has let it go. The server
    /// releasing a held session before it moves it (`POST /sessions/:id/move`) is not the person's to see.
    static func confirmMessage(_ answer: SessionMoveTargets, to target: SessionMoveTarget,
                               from workspace: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var paragraphs = [l10n.t(OrbitL10n.Sessions.folderConfirmConversation, ["workspace": .text(target.name)])]
        switch target.conversation {
        case .rebuilt: paragraphs.append(l10n.t(OrbitL10n.Sessions.folderConfirmSummarized))
        case .handedOver: paragraphs.append(l10n.t(OrbitL10n.Sessions.folderConfirmHandedOver))
        case .continues, nil: break
        }
        // A project's coordinator takes its project along (the server writes both together).
        if let coordinates = answer.coordinates {
            paragraphs.append(l10n.t(OrbitL10n.Sessions.folderConfirmCoordinates,
                                     ["project": .text(coordinates.title), "workspace": .text(target.name)]))
        }
        if let files = filesSentence(answer, from: workspace, l10n: l10n) { paragraphs.append(files) }
        if answer.needsEnd, answer.coordinates != nil {
            // A released coordinator is not handed Orbit's updates: they wait on the project page.
            paragraphs.append(l10n.t(OrbitL10n.Sessions.folderConfirmUpdatesWait))
        }
        return paragraphs.joined(separator: "\n\n")
    }

    /// What becomes of the changes the session made: how many aren't merged yet, on which branch, in
    /// which workspace (web `moveFilesSentence`). Nil when the session changed nothing on a branch.
    static func filesSentence(_ answer: SessionMoveTargets, from workspace: String,
                              l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let branch = answer.branch, answer.changedFiles > 0 else { return nil }
        let unmerged = answer.unmergedFiles
        guard unmerged > 0 else {
            return l10n.t(OrbitL10n.Sessions.folderFilesStay, ["branch": .text(branch), "workspace": .text(workspace)])
        }
        return l10n.t(OrbitL10n.Sessions.folderFilesUnmerged,
                      ["count": .number(unmerged), "target": .text(answer.mergeTarget ?? "main"),
                       "branch": .text(branch), "workspace": .text(workspace)])
    }

    /// The confirmation's button.
    static var confirmAction: String { Words(OrbitL10n(.en)).confirmAction }

    /// What the panel says while the move is under way: one request, which on a held session waits
    /// for its runner to let it go first.
    static var moving: String { Words(OrbitL10n(.en)).moving }

    /// The toast once the session is in the other workspace.
    static func movedToWorkspace(_ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.folderMovedToWorkspace, ["workspace": .text(name)])
    }

    /// The alert when it isn't, over the reason.
    static var couldNotMove: String { Words(OrbitL10n(.en)).couldNotMove }

    /// The move's reason goes below the failed-action title. A refusal (409) is the server's own
    /// sentence, shown as it is; other failures also show only their reason.
    static func moveFailed(_ error: Error) -> String {
        APIClient.failureReason(error)
    }
}
