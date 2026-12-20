package io.orbitd.android.directory

/**
 * What the multi-machine workspace surfaces say (docs/workspace-machines-design.md §9, board docs/mocks/workspace-machines), in the web's
 * words: the source-first Create workspace card, Workspace settings → Machines, the composer's machine pill, the 0-machine state, and
 * the SubAgent sync badge.
 */
object WorkspaceMachinesCopy {
    // Create workspace (§9.1).
    const val CREATE_TITLE = "Create workspace"
    const val CREATE_LEAD = "Choose where your workspace starts."
    const val WELCOME = "Welcome to Orbit"
    const val SOURCE = "Workspace source"
    const val FROM_MACHINE = "From a machine"
    const val GITHUB_HELP = "Clone from GitHub. You can attach more machines to this workspace later."
    const val MACHINE_HELP = "Uses a folder on this machine. Stays on this machine."
    const val MACHINE = "Machine"
    const val CONNECT_MACHINE = "Connect a machine"
    const val EXISTING_FOLDER = "Existing folder"
    const val NEW_FOLDER = "New folder"
    const val FOLDER_NAME = "Folder name"
    const val EXISTING_PATH_HINT = "Enter the full path to an existing folder."
    const val WORKSPACE_NAME = "Workspace name"
    const val RUN_ON = "Run on"
    const val RUN_ON_MORE = "Add more anytime in workspace settings."
    const val CLOUD_PREPARING = "Orbit Cloud is getting ready"
    const val CLOUD_PREPARING_DETAIL = "You can choose a repository while your machine starts."
    const val CANCEL = "Cancel"

    // Workspace settings → Machines (§9.3).
    const val MACHINES = "Machines"
    const val MACHINES_LEAD = "Manage where this workspace runs."
    const val MACHINES_REORDER = "Drag to reorder. Auto uses the first eligible machine in priority order."
    const val ADD_MACHINE_BUTTON = "+ Add machine"
    const val AUTO = "Auto"
    const val MANUAL_ONLY = "Manual only"
    const val REMOVE = "Remove from workspace"
    const val AUTO_TIP = "Auto: new sessions can land here, in priority order."
    const val MANUAL_TIP = "Manual only: runs sessions only when someone picks this machine."
    const val MANUAL_RANK = "Manual only: Auto never picks it"
    const val RETRY = "Retry"
    const val MOVE_UP = "Move up"
    const val MOVE_DOWN = "Move down"
    const val LAST_MACHINE = "Cannot remove the last machine. Delete the workspace instead."
    const val LOCAL_ONE_MACHINE = "Local-folder workspaces run on one machine."
    const val NO_MACHINES = "No machines attached. Add a machine to start new sessions in this workspace."
    const val ADD_MACHINE_TITLE = "Add a machine"
    const val CLONE_AUTOMATICALLY = "Clone automatically"
    const val USE_EXISTING_FOLDER = "Use existing folder"
    const val FOLDER = "Folder"
    const val FOLDER_ROOTS = "Choose a folder under home or the repos root."
    const val NO_UNATTACHED = "No unattached machines"
    const val ADD = "Add"
    const val ONLINE = "Online"
    const val OFFLINE = "Offline"
    const val READY = "Ready"
    const val WAITING_TO_CLONE = "Waiting to clone"
    /** The composer pill's word. */
    const val CLONING = "Cloning"
    const val CLONING_NOW = "Cloning…"
    const val CLONE_FAILURE = "Couldn't clone the repository."
    fun cloning(progress: Int) = "Cloning $progress%"
    fun cloneFailure(error: String?) = if (error.isNullOrEmpty()) CLONE_FAILURE else "Couldn't clone: $error"
    fun priority(rank: Int) = "Priority $rank"
    fun attachTo(workspace: String) = "Attach another machine to $workspace."
    fun clonesOnto(machine: String) = "Orbit clones the repository onto $machine."
    fun reorder(machine: String) = "Reorder $machine"
    fun routing(machine: String) = "$machine routing"
    fun more(machine: String) = "More for $machine"

    // Sidebar (§9.2).
    const val NO_MACHINES_ATTACHED = "No machines attached"
    const val NO_AUTO_MACHINE = "No machine available for Auto routing"
    fun machineCount(count: Int) = "$count ${if (count == 1) "machine" else "machines"}"

    // Composer (§9.4). The pill names Pick for me alongside the automatic target, or the pinned machine.
    const val PICK_FOR_ME = "Pick for me"
    const val FULL = "Full"
    const val NO_MACHINE_READY = "No machine ready"
    const val NO_MACHINE_READY_ARIA = "No machine ready. Choose a machine"
    const val ADD_A_MACHINE = "Add a machine"
    const val ATTACH_TO_START = "Attach a machine to start a session"
    const val PREVIOUS_AVAILABLE = "Previous conversations are still available."
    const val ALL_CONVERSATIONS = "All conversations"
    const val CLONE_FAILED = "Clone failed"
    const val SEND = "Send"
    fun pickForMe(machine: String) = "$PICK_FOR_ME · $machine"
    fun autoNow(machine: String) = "Now: $machine · first ready machine in priority order"
    fun autoNowFull(machine: String, total: Int) =
        "Now: $machine · all $total slots busy, so it waits for one. No other machine can take it."
    fun allSlotsBusy(total: Int, waiting: Int) =
        listOfNotNull("All $total slots busy", waiting.takeIf { it > 0 }?.let { "$it waiting" }).joinToString(" · ")
    fun runsAutomatically(machine: String, full: Boolean = false) =
        "Runs on $machine, picked automatically${if (full) ", all slots busy" else ""}"
    fun runsPinned(machine: String) = "Runs on $machine, pinned"
    fun overrideLine(machine: String) = "Machine override for this session · $machine"

    // SubAgent block (§9.4).
    const val REMOVED_MACHINE = "Removed machine"
    fun synced(machine: String, sha: String) = "$machine · synced ${sha.take(7)}"
    fun returned(sha: String) = "returned ${sha.take(7)}"
}
