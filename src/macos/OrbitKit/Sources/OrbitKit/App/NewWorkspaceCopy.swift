import Foundation

/// New workspace on a machine that may have workspaces already (docs/mocks/new-workspace-form/02-apple-entry, owner A
/// 2026-11-20): the + on the Workspaces group, its menu of machines, the machine page's row and the page's title. The
/// card on the page says `MachineSetupCopy`'s sentences.
public enum NewWorkspaceCopy {
    /// The page's title, the machine page's row, and the +'s accessibility label.
    public static func newWorkspace(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.newWorkspace) }
    public static let NEW_WORKSPACE = newWorkspace(OrbitL10n(.en))
    /// Heads the + menu's machines.
    public static func newWorkspaceOn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.pickerNewWorkspaceOn) }
    public static let NEW_WORKSPACE_ON = newWorkspaceOn(OrbitL10n(.en))

    /// What a machine in that menu holds, and whether it is here.
    public static func machineDetail(workspaces: Int, online: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let held = l10n.t(OrbitL10n.Sessions.pickerWorkspacesHeld, ["count": .number(workspaces)])
        return online ? held : "\(l10n.t(OrbitL10n.Common.offline)) · \(held)"
    }
}
