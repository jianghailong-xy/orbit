import Foundation

/// A session held by its GitHub workspace's clone (queuedReason `WORKSPACE_CLONING` / `WORKSPACE_CLONE_FAILED`): the
/// port of web's `CloneWaitNotice` and the clone words of `runnerSlots.ts` (board docs/mocks/clone-progress-wait-card,
/// option A). The waiting card names the repository, draws git's percentage once the stream has relayed one, and says
/// where; the list row reads `Cloning · 42%`. Every sentence is the web's.
public enum QueuedClone {
    public static let cloning = "WORKSPACE_CLONING"
    public static let failed = "WORKSPACE_CLONE_FAILED"
    /// Web `CLONE_WAIT_TITLE` and `CLONE_FAILED_TITLE`: the row's word before a percentage, and the plain titles.
    public static func waitTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerCloneWaitTitle) }
    public static let WAIT_TITLE = waitTitle(OrbitL10n(.en))
    public static func failedTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.pickerMachineCloneFailed) }
    public static let FAILED_TITLE = failedTitle(OrbitL10n(.en))
    /// Web `CLONE_FAILED_WAIT`: no mention of the conversation's first line, which a session may not have.
    public static func failedWait(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerCloneFailedWait) }
    public static let FAILED_WAIT = failedWait(OrbitL10n(.en))
    /// Web `CLONE_WAIT_STARTS`.
    public static func starts(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerCloneStarts) }
    public static let STARTS = starts(OrbitL10n(.en))

    /// Whether the clone holds this session: queued, and the server named that gate.
    public static func holds(_ s: Session) -> Bool {
        s.effectiveRunState == .queued && s.queuedReason == cloning
    }

    /// Whether a failed clone holds this session: queued, and the server named `WORKSPACE_CLONE_FAILED`.
    public static func holdsFailed(_ s: Session) -> Bool {
        s.effectiveRunState == .queued && s.queuedReason == failed
    }

    /// Web `cloneWaitTitle`: `Waiting to clone owner/name` or `Cloning owner/name`.
    public static func title(state: CloneState, repository: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(state == .cloning ? OrbitL10n.Projects.runnerCloneCloningRepository : OrbitL10n.Projects.runnerCloneWaitingRepository,
               ["repository": .text(repository)])
    }

    /// Web `cloneStage`: the stage over the waiting card's bar. Queued before the runner starts, Preparing on GitHub
    /// until git's first percentage, then Downloading for receiving (the bar's first nine tenths) and Unpacking for
    /// resolving deltas.
    public static func stage(state: CloneState, progress: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if state == .pending { return l10n.t(OrbitL10n.Sessions.displayQueued) }
        guard let progress else { return l10n.t(OrbitL10n.Projects.runnerClonePreparing) }
        return l10n.t(progress < 90 ? OrbitL10n.Projects.runnerCloneDownloading : OrbitL10n.Projects.runnerCloneUnpacking)
    }

    /// Web `cloneRowLabel`: a held session's list line once git has reported a percentage.
    public static func rowLabel(progress: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.runnerCloneProgress, ["progress": .text(String(progress))])
    }

    /// The sentence under the title: where, and when this session starts. Web `CloneWaitNotice`.
    /// With no machine named, only when it starts.
    public static func sentence(machine: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let machine, !machine.isEmpty else { return starts(l10n) }
        return l10n.t(OrbitL10n.Projects.runnerCloneOn, ["machine": .text(machine), "starts": .text(starts(l10n))])
    }

    /// The list row's line for a session held by its clone, or nil when this is not one. The percentage is the one
    /// the stream relayed for a clone it says is under way.
    public static func rowLine(_ s: Session, heard: CloneHeard?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch s.queuedReason {
        case cloning:
            if let heard, heard.state == .cloning, let progress = heard.progress { return rowLabel(progress: progress, l10n: l10n) }
            return waitTitle(l10n)
        case failed: return failedTitle(l10n)
        default: return nil
        }
    }

    /// What the waiting card draws.
    public struct Card: Equatable, Sendable {
        public let state: CloneState
        public let progress: Int?
        public let repository: String
        public init(state: CloneState, progress: Int?, repository: String) {
            self.state = state
            self.progress = progress
            self.repository = repository
        }
        public var title: String { title(OrbitL10n(.en)) }
        public func title(_ l10n: OrbitL10n) -> String { QueuedClone.title(state: state, repository: repository, l10n: l10n) }
        public var stage: String { stage(OrbitL10n(.en)) }
        public func stage(_ l10n: OrbitL10n) -> String { QueuedClone.stage(state: state, progress: progress, l10n: l10n) }
    }

    /// Where a held session's clone stands, or nil when this is not a GitHub clone still under way (then the plain
    /// queued words stand). Failed is not drawn here: the failed-clone card says why, with Retry. Web `useCloneWait`.
    public static func card(session s: Session, workspace: SessionAgentRef?, heard: CloneHeard?,
                            storedAt: Date?) -> Card? {
        guard holds(s), let workspace, let stored = workspace.cloneState,
              let repository = WorkspaceClone.repositoryOf(workspace.repoUrl),
              let clone = WorkspaceClone.now(stored: stored, live: heard, storedAt: storedAt),
              clone.state == .pending || clone.state == .cloning else { return nil }
        return Card(state: clone.state, progress: clone.progress, repository: repository)
    }
}
