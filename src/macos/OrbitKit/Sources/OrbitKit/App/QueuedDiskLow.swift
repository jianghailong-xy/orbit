import Foundation

/// A new session held by Keep Free (queuedReason `disk_below_floor`): its workspace's disk has less
/// free than its runner's floor, so the server does not start it until the runner reports space above
/// it. The list's and header's word, and the warning card above the composer with Start anyway
/// (`DiskLowCardView`). Every word is web `runnerSlots.ts`'s (`DISK_LOW_TITLE`, `DISK_LOW_WAIT`).
public enum QueuedDiskLow {
    public static let reason = "disk_below_floor"
    public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerDiskLow) }
    public static let title = title(OrbitL10n(.en))
    public static func wait(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerDiskLowWait) }
    public static let wait = wait(OrbitL10n(.en))
    /// Under the title in the bubble a tap on a workspace folder's amber badge opens on iOS, where no
    /// hover shows the web's tooltip: the same reason, said of the workspace rather than one session.
    public static func workspaceWait(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerDiskLowWorkspaceWait) }
    public static let workspaceWait = workspaceWait(OrbitL10n(.en))
    /// The warning card's press (web `DISK_LOW_START_ANYWAY`): start this session below the floor regardless,
    /// `POST /sessions/:id/start-anyway`.
    public static func startAnyway(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerStartAnyway) }
    public static let startAnyway = startAnyway(OrbitL10n(.en))
    /// What a refused press says (web `DISK_LOW_START_ANYWAY_FAILED`), above the server's reason.
    public static func startAnywayFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerStartAnywayFailed) }
    public static let startAnywayFailed = startAnywayFailed(OrbitL10n(.en))

    /// Whether Keep Free holds this session: queued, and the server named that gate.
    public static func holds(_ s: Session) -> Bool {
        s.effectiveRunState == .queued && s.queuedReason == reason
    }
}
