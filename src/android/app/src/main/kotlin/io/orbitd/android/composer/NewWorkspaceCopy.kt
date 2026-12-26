package io.orbitd.android.composer

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings

/**
 * New workspace on a machine that may have workspaces already (docs/mocks/new-workspace-form/02-apple-entry, owner A 2026-11-20): the
 * + on the drawer's Workspaces heading, its menu of machines, the machine page's row and the page's title. Words of iOS's
 * `NewWorkspaceCopy.swift`; the card on the page says `MachineSetupCopy`'s sentences.
 */
object NewWorkspaceCopy {
    /** The page's title, the machine page's row, and the +'s accessibility label. */
    fun newWorkspace(l10n: OrbitL10n = ENGLISH) = l10n.t(Settings.newWorkspace)
    val NEW_WORKSPACE get() = newWorkspace()
    /** Heads the + menu's machines. */
    fun newWorkspaceOn(l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.pickerNewWorkspaceOn)
    val NEW_WORKSPACE_ON get() = newWorkspaceOn()

    /** What a machine in that menu holds, and whether it is here. */
    fun machineDetail(workspaces: Int, online: Boolean, l10n: OrbitL10n = ENGLISH): String {
        val held = l10n.t(Sessions.pickerWorkspacesHeld, mapOf("count" to workspaces))
        return if (online) held else "${l10n.t(Common.offline)} · $held"
    }
}
