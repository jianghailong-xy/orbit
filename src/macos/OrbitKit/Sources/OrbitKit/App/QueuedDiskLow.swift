import Foundation

/// A new session held by Keep Free (queuedReason `disk_below_floor`): its workspace's disk has less
/// free than its runner's floor, so the server does not start it until the runner reports space above
/// it. The list's and header's word, and the warning card above the composer with Start anyway
/// (`DiskLowCardView`). Every word is web `runnerSlots.ts`'s (`DISK_LOW_TITLE`, `DISK_LOW_WAIT`).
public enum QueuedDiskLow {
    public static let reason = "disk_below_floor"
    public static let title = "Low disk space"
    public static let wait = "This runner has less free disk space than its Keep Free setting. This session starts once space is freed."
    /// Under the title in the bubble a tap on a workspace folder's amber badge opens on iOS, where no
    /// hover shows the web's tooltip: the same reason, said of the workspace rather than one session.
    public static let workspaceWait = "This runner has less free disk space than its Keep Free setting. A session waits until space is freed."
    /// The warning card's press (web `DISK_LOW_START_ANYWAY`): start this session below the floor regardless,
    /// `POST /sessions/:id/start-anyway`.
    public static let startAnyway = "Start anyway"
    /// What a refused press says (web `DISK_LOW_START_ANYWAY_FAILED`), above the server's reason.
    public static let startAnywayFailed = "Couldn't start it"

    /// Whether Keep Free holds this session: queued, and the server named that gate.
    public static func holds(_ s: Session) -> Bool {
        s.effectiveRunState == .queued && s.queuedReason == reason
    }
}
