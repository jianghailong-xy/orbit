import Foundation

/// Change: where a project is coordinated from (docs/mocks/coordinator-move-workspace/04-change) —
/// the Swift twin of the web's `lib/coordinatorWorkspace.ts`. One door for both ways of getting
/// there: the coordinator conversation moves along when it can (`POST /sessions/:id/move`), or a new,
/// empty one opens there (`POST /projects/:id/coordinator/replace` with `{ workspaceId }`). Which way
/// each workspace allows is the server's answer: `move-targets` for a conversation that exists, and
/// for one that does not (in Trash, never opened) the two refusals `sessions.create` gives a
/// workspace — disabled, or on no runner — read off the workspace list.
public enum CoordinatorChangeCopy {
    /// The words in one UI language, read from the shared catalog (the web's `changeCopy`); the static
    /// members below are the English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var button: String { l10n.t(OrbitL10n.Projects.projectChangeButton) }
        public var title: String { l10n.t(OrbitL10n.Projects.projectChangeTitle) }
        public func sub(_ project: String, from: String?) -> String {
            from.map { l10n.t(OrbitL10n.Projects.projectChangeSub, ["project": .text(project), "from": .text($0)]) }
                ?? project
        }
        public var current: String { l10n.t(OrbitL10n.Projects.projectChangeCurrent) }
        public var runnerOffline: String { l10n.t(OrbitL10n.Projects.projectRunnerOffline) }
        public var comesAlong: String { l10n.t(OrbitL10n.Projects.projectChangeComesAlong) }
        public var newConversation: String { l10n.t(OrbitL10n.Projects.projectChangeNewConversation) }
        public var foot: String { l10n.t(OrbitL10n.Projects.projectChangeFoot) }
        public var disabled: String { l10n.t(OrbitL10n.Projects.projectWorkspaceDisabled) }
        public var noRunner: String { l10n.t(OrbitL10n.Projects.projectWorkspaceNoRunner) }
        public var cancel: String { l10n.t(OrbitL10n.Common.cancel) }
        public var move: String { l10n.t(OrbitL10n.Projects.projectChangeMove) }
        public var startThere: String { l10n.t(OrbitL10n.Projects.projectChangeStartThere) }

        /// The confirmation's title, either way.
        public func title(project: String, to: String) -> String {
            l10n.t(OrbitL10n.Projects.projectChangeConfirmTitle, ["project": .text(project), "to": .text(to)])
        }

        /// The confirmation when the conversation can come along: both ways, the move first. `files`
        /// is the sentence about changes left on the branch (`SessionMoveCopy.filesSentence`), when
        /// there are any.
        public func moveParagraphs(to: String, from: String, files: String?) -> [String] {
            let move = l10n.t(OrbitL10n.Projects.projectChangeMoveLine, ["to": .text(to)])
            return [
                files.map { "\(move) \($0)" } ?? move,
                l10n.t(OrbitL10n.Projects.projectChangeStartLine, ["from": .text(from), "to": .text(to)]),
                l10n.t(OrbitL10n.Projects.projectChangeEitherWay),
            ]
        }

        /// The confirmation when only a new conversation can open there: why, first, when there is one.
        public func newParagraphs(to: String, from: String?, outgoing: OutgoingCoordinator,
                                  reason: String?) -> [String] {
            var paragraphs: [String] = []
            if let reason, outgoing != .none {
                paragraphs.append(l10n.t(OrbitL10n.Projects.projectChangeCannotCome,
                                         ["reason": .text(CoordinatorChangeCopy.sentence(reason))]))
            }
            switch outgoing {
            case .open:
                paragraphs.append(from.map {
                    l10n.t(OrbitL10n.Projects.projectChangeCompletesIn, ["from": .text($0), "to": .text(to)])
                } ?? l10n.t(OrbitL10n.Projects.projectChangeCompletes, ["to": .text(to)]))
            case .completed:
                paragraphs.append(from.map {
                    l10n.t(OrbitL10n.Projects.projectChangeStaysIn, ["from": .text($0), "to": .text(to)])
                } ?? l10n.t(OrbitL10n.Projects.projectChangeStays, ["to": .text(to)]))
            case .none:
                paragraphs.append(l10n.t(OrbitL10n.Projects.projectChangeOpensEmpty, ["to": .text(to)]))
            }
            paragraphs.append(l10n.t(OrbitL10n.Projects.projectChangeTasksKeep))
            return paragraphs
        }

        /// The new start's button: it completes an open conversation, and says so.
        public func newAction(_ to: String, outgoing: OutgoingCoordinator) -> String {
            l10n.t(outgoing == .open ? OrbitL10n.Projects.projectChangeCompleteAndStart : OrbitL10n.Projects.projectChangeStartIn,
                   ["to": .text(to)])
        }
    }
    private static let en = Words(OrbitL10n(.en))

    /// The coordinator menu's item, and the Unavailable and Trash cards' button.
    public static var button: String { en.button }
    public static var title: String { en.title }
    public static func sub(_ project: String, from: String?) -> String { en.sub(project, from: from) }
    public static var current: String { en.current }
    public static var runnerOffline: String { en.runnerOffline }
    public static var comesAlong: String { en.comesAlong }
    public static var newConversation: String { en.newConversation }
    public static var foot: String { en.foot }
    public static var disabled: String { en.disabled }
    public static var noRunner: String { en.noRunner }
    public static var cancel: String { en.cancel }
    public static var move: String { en.move }
    public static var startThere: String { en.startThere }

    /// The confirmation's title, either way.
    public static func title(project: String, to: String) -> String { en.title(project: project, to: to) }

    public static func moveParagraphs(to: String, from: String, files: String?) -> [String] {
        en.moveParagraphs(to: to, from: from, files: files)
    }

    public static func newParagraphs(to: String, from: String?, outgoing: OutgoingCoordinator,
                                     reason: String?) -> [String] {
        en.newParagraphs(to: to, from: from, outgoing: outgoing, reason: reason)
    }

    public static func newAction(_ to: String, outgoing: OutgoingCoordinator) -> String {
        en.newAction(to, outgoing: outgoing)
    }

    fileprivate static func sentence(_ text: String) -> String {
        guard let last = text.last, ".!?".contains(last) else { return "\(text)." }
        return text
    }
}

/// What the conversation being left behind is.
public enum OutgoingCoordinator: Equatable, Sendable {
    case open
    case completed
    /// None, or in Trash: there is no conversation to bring or to complete.
    case none

    /// Read off the coordinator card's status, as the web's `ProjectCoordinatorSection` reads it.
    public init(_ status: ProjectCoordinatorStatus?) {
        guard CoordinatorChangeLogic.conversationID(status) != nil, let session = status?.coordination.session else {
            self = .none
            return
        }
        self = session.lifecycleState == .completed ? .completed : .open
    }
}

/// How a picked workspace can take the project: the conversation moves along, or a new one opens there.
public enum CoordinatorChangeWay: Equatable, Sendable {
    case move
    case new
}

/// One workspace in Change.
public struct CoordinatorChangeRow: Identifiable, Equatable, Sendable {
    public let workspaceId: String
    public let name: String
    public let provider: String
    /// `<Provider> · <runner>` (empty for the current workspace when its runner is not known), or why
    /// nothing can open there. The Current mark says which one is current.
    public let detail: String
    /// Nil for the current workspace and for one nothing can open in (greyed).
    public let way: CoordinatorChangeWay?
    /// Why the conversation cannot come along, for a `new` row (the server's sentence); why nothing
    /// can open there, for a greyed one.
    public let reason: String?
    public let isCurrent: Bool
    public let runnerOffline: Bool

    public var id: String { workspaceId }

    public init(workspaceId: String, name: String, provider: String, detail: String,
                way: CoordinatorChangeWay?, reason: String?, isCurrent: Bool, runnerOffline: Bool) {
        self.workspaceId = workspaceId
        self.name = name
        self.provider = provider
        self.detail = detail
        self.way = way
        self.reason = reason
        self.isCurrent = isCurrent
        self.runnerOffline = runnerOffline
    }

    /// The row's second line: its detail and, where it can be picked, which way the project goes.
    public var subtitle: String { subtitle(OrbitL10n(.en)) }

    public func subtitle(_ l10n: OrbitL10n) -> String {
        let words = CoordinatorChangeCopy.Words(l10n)
        let wayText = way.map { $0 == .move ? words.comesAlong : words.newConversation }
        return [detail, wayText].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

public enum CoordinatorChangeLogic {
    /// The conversation that can come along: one that exists and is not in Trash.
    public static func conversationID(_ status: ProjectCoordinatorStatus?) -> String? {
        guard let status, status.state != .trashed, let session = status.coordination.session,
              session.lifecycleState != .trash else { return nil }
        return session.id
    }

    /// The rows for a coordinator conversation that exists: its own workspace first, then the
    /// server's targets.
    public static func rows(_ answer: SessionMoveTargets, currentID: String, currentName: String,
                            currentProvider: String = "claude",
                            providerName: (String) -> String) -> [CoordinatorChangeRow] {
        let rows = answer.targets.map { t -> CoordinatorChangeRow in
            let comesAlong = answer.reason == nil && t.reason == nil
            let way: CoordinatorChangeWay? = comesAlong ? .move : t.startsCoordinator ? .new : nil
            let detail = way == nil ? (t.reason ?? "")
                : [providerName(t.provider), t.runnerName].compactMap { $0 }.filter { !$0.isEmpty }
                    .joined(separator: " · ")
            return CoordinatorChangeRow(
                workspaceId: t.workspaceId, name: t.name, provider: t.provider, detail: detail, way: way,
                reason: comesAlong ? nil : (answer.reason ?? t.reason), isCurrent: false,
                runnerOffline: way != nil && t.runnerId != nil && !t.runnerOnline)
        }
        let current = CoordinatorChangeRow(workspaceId: currentID, name: currentName, provider: currentProvider,
                                           detail: "", way: nil, reason: nil, isCurrent: true, runnerOffline: false)
        return [current] + rows
    }

    /// The rows when there is no conversation to bring (in Trash, or never opened): every usable
    /// workspace takes a new one. `runnerOnline` answers nil for a runner whose liveness isn't known
    /// yet, which draws no Runner offline.
    public static func rows(_ workspaces: [Agent], currentWorkspaceID: String?,
                            runnerName: (String) -> String?, runnerOnline: (String) -> Bool?,
                            providerName: (String) -> String,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> [CoordinatorChangeRow] {
        let words = CoordinatorChangeCopy.Words(l10n)
        let rows = workspaces.map { w -> CoordinatorChangeRow in
            let provider = w.defaultProvider
            let usual = [providerName(provider), w.runnerId.flatMap(runnerName)]
                .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
            if w.id == currentWorkspaceID {
                return CoordinatorChangeRow(workspaceId: w.id, name: w.name, provider: provider, detail: usual,
                                            way: nil, reason: nil, isCurrent: true, runnerOffline: false)
            }
            let reason = w.enabled == false ? words.disabled
                : w.runnerId == nil ? words.noRunner : nil
            return CoordinatorChangeRow(
                workspaceId: w.id, name: w.name, provider: provider, detail: reason ?? usual,
                way: reason == nil ? .new : nil, reason: reason, isCurrent: false,
                runnerOffline: reason == nil && w.runnerId.flatMap(runnerOnline) == false)
        }
        // The current workspace leads, as it does when the server lists the targets.
        return rows.filter(\.isCurrent) + rows.filter { !$0.isCurrent }
    }

    /// The sheet's one row array: the workspaces to pick, or the single sentence that stands in while
    /// the server's targets are being read or could not be. The view draws it with one ForEach and no
    /// branch of its own around the rows.
    public static func listRows(_ rows: [CoordinatorChangeRow]?, failure: String?,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> [CoordinatorChangeListRow] {
        if let rows { return rows.map(CoordinatorChangeListRow.pick) }
        return [.note(failure ?? SessionMoveCopy.Words(l10n).loadingWorkspaces)]
    }
}

/// One row of the change-workspace sheet's list.
public enum CoordinatorChangeListRow: Equatable, Sendable, Identifiable {
    case pick(CoordinatorChangeRow)
    /// A sentence about the rows themselves (still loading, or why they could not be read).
    case note(String)

    public var id: String {
        switch self {
        case .pick(let row): "pick:\(row.id)"
        case .note(let text): "note:\(text)"
        }
    }
}

/// Start a new coordinator as a New Session draft (board coordinator-replace-model ⑦; the web's
/// `?intent=coordinator`): the ordinary draft, framed as the project's next coordinator. Nothing is completed
/// until its Send, which replaces the coordinator on what the draft picked, with the draft as its first
/// instruction. The web's words (`WorkspaceView`, `CoordinatorChange.tsx`).
public enum CoordinatorDraftCopy {
    public static func banner(project: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "◧ " + l10n.t(OrbitL10n.Sessions.consoleNewCoordinatorFor, ["project": .text(project)])
    }
    public static var detail: String { detail(OrbitL10n(.en)) }
    public static func detail(_ l10n: OrbitL10n) -> String { "— " + l10n.t(OrbitL10n.Sessions.consoleNewCoordinatorDetail) }
    /// The banner's ✕: the draft is left, and the coordinator stays as it is.
    public static var keep: String { keep(OrbitL10n(.en)) }
    public static func keep(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.consoleKeepCoordinator) }
    /// The first instruction the draft opens with, the project as a `#` reference: ready to send, so picking
    /// the model and pressing Send is enough. Sent to the agent, so it stays English.
    public static func takeOverPrompt(project: String) -> String {
        "#\(project) Take over coordinating this project: read where it stands, report it, and carry on from there."
    }
    public static func failed(_ reason: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.projectNativeCoordinatorStartFailed, ["reason": .text(reason)])
    }
}
