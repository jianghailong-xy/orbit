import Foundation

/// A session its Cloud Runner's memory holds (queuedReason `runner_memory_low`): the runner claims nothing while less
/// than one more turn's memory is free. Said as the queue word (`Session.queueWord`) in the queue's own colour and as
/// the in-session wait card (`MemoryLowCardView`). The words are web `runnerSlots.ts`'s (`MEMORY_LOW_TITLE`,
/// `MEMORY_LOW_WAIT`).
public enum QueuedMemoryLow {
    public static let reason = "runner_memory_low"
    public static func title(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(OrbitL10n.Projects.runnerMemoryLow) }
    public static func wait(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(OrbitL10n.Projects.runnerMemoryLowWait) }
    public static var title: String { title() }
    public static var wait: String { wait() }

    /// Whether Cloud Runner memory pressure holds this session: queued, and the server named that gate.
    public static func holds(_ s: Session) -> Bool {
        s.effectiveRunState == .queued && s.queuedReason == reason
    }

    /// The same check from the status and queuedReason facts a console adopts individually.
    public static func holds(status: RunStatus, queuedReason: String?) -> Bool {
        status == .pending && queuedReason == reason
    }
}
