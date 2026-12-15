import Foundation

/// A session its Cloud Runner's memory holds (queuedReason `runner_memory_low`): the runner claims nothing while less
/// than one more turn's memory is free. Said as the queue word (`Session.queueWord`) in the queue's own colour. The
/// word is web `runnerSlots.ts`'s (`MEMORY_LOW_TITLE`).
public enum QueuedMemoryLow {
    public static let reason = "runner_memory_low"
    public static let title = "Runner low on memory"
}
