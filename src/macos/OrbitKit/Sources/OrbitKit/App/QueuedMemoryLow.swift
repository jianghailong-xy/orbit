import Foundation

/// A session its Cloud Runner's memory holds (queuedReason `runner_memory_low`): the runner claims nothing while less
/// than one more turn's memory is free. Said as the queue word (`Session.queueWord`) in the queue's own colour and as
/// the in-session wait card (`MemoryLowCardView`). The words are web `runnerSlots.ts`'s (`MEMORY_LOW_TITLE`,
/// `MEMORY_LOW_WAIT`).
public enum QueuedMemoryLow {
    public static let reason = "runner_memory_low"
    public static let title = "Runner low on memory"
    public static let wait = "This Cloud Runner has less than 1 GB of memory free for another session. This session starts once memory frees up."

    /// Whether Cloud Runner memory pressure holds this session: queued, and the server named that gate.
    public static func holds(_ s: Session) -> Bool {
        s.effectiveRunState == .queued && s.queuedReason == reason
    }

    /// The same check from the status and queuedReason facts a console adopts individually.
    public static func holds(status: RunStatus, queuedReason: String?) -> Bool {
        status == .pending && queuedReason == reason
    }
}
