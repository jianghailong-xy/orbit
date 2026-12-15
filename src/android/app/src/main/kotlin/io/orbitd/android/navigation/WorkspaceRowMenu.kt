package io.orbitd.android.navigation

import io.orbitd.android.composer.ManagedRunner
import io.orbitd.android.directory.DirectoryWorkspace

/** One entry of a drawer workspace row's long-press menu (docs/mocks/workspace-row-menu), or the rule between its groups. */
enum class WorkspaceRowItem(val label: String?) {
    WAKE("Wake machine"),
    NEW_SESSION("New session"),
    DIVIDER(null),
    ADD_MACHINE("Add machine…"),
    SETTINGS("Settings"),
}

/** The long press's spoken name on a drawer workspace row. */
const val WORKSPACE_ROW_ACTIONS = "Workspace actions"

/**
 * A drawer workspace row's menu, top to bottom: Wake machine while its runner is the account's Orbit Cloud runner asleep and the server
 * offers a wake; New session while it has a machine; then, under a rule, Add machine… for a GitHub workspace and Settings, always last.
 * A GitHub workspace with no machine leads with Add machine… instead. Delete and Disable stay on the Settings page.
 * [managed] is the account's managed runner status as the drawer last read it.
 */
fun workspaceRowMenu(workspace: DirectoryWorkspace, managed: ManagedRunner.Status?): List<WorkspaceRowItem> {
    val github = workspace.source == "GITHUB"
    val hasMachine = if (github) workspace.machines.orEmpty().isNotEmpty() else workspace.runnerId != null
    // The row's own reading of its runner (its Asleep / Going to sleep label), plus the server's say that a wake is on offer.
    val wake = ManagedRunner.row(workspace.runnerId, managed)?.asleep == true && managed?.canWake == true
    val top = buildList {
        if (wake) add(WorkspaceRowItem.WAKE)
        if (hasMachine) add(WorkspaceRowItem.NEW_SESSION)
        if (github && !hasMachine) add(WorkspaceRowItem.ADD_MACHINE)
    }
    return buildList {
        addAll(top)
        if (top.isNotEmpty()) add(WorkspaceRowItem.DIVIDER)
        if (github && hasMachine) add(WorkspaceRowItem.ADD_MACHINE)
        add(WorkspaceRowItem.SETTINGS)
    }
}
