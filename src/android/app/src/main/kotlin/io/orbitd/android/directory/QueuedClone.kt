package io.orbitd.android.directory

import io.orbitd.android.composer.CloneHeard
import io.orbitd.android.composer.CloneState
import io.orbitd.android.composer.WorkspaceClone
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * A session held by its GitHub workspace's clone (queuedReason `WORKSPACE_CLONING` / `WORKSPACE_CLONE_FAILED`). Every word is web
 * `runnerSlots.ts`'s (`CLONE_WAIT_TITLE`, `cloneWaitTitle`, `CLONE_WAIT_STARTS`, `cloneRowLabel`, `CLONE_FAILED_*`), and the waiting
 * card's logic is web `useCloneWait` (docs/mocks/clone-progress-wait-card).
 */
internal object QueuedClone {
    const val REASON_CLONING = "WORKSPACE_CLONING"
    const val REASON_FAILED = "WORKSPACE_CLONE_FAILED"
    private val EN = OrbitL10n(UiLanguage.EN)
    fun title(l10n: OrbitL10n) = l10n.t(Projects.runnerCloneWaitTitle)
    fun failedTitle(l10n: OrbitL10n) = l10n.t(Sessions.pickerMachineCloneFailed)
    fun failedWait(l10n: OrbitL10n) = l10n.t(Projects.runnerCloneFailedWait)
    fun starts(l10n: OrbitL10n) = l10n.t(Projects.runnerCloneStarts)
    /** [starts], after the machine the clone is on. */
    fun startsOn(machine: String, l10n: OrbitL10n) = l10n.t(Projects.runnerCloneOn, mapOf("machine" to machine, "starts" to starts(l10n)))

    fun isCloning(gate: QueuedGate?): Boolean = gate?.queuedReason == REASON_CLONING
    fun isFailed(gate: QueuedGate?): Boolean = gate?.queuedReason == REASON_FAILED
    fun isHeld(gate: QueuedGate?): Boolean = isCloning(gate) || isFailed(gate)

    /** The waiting card's title while a clone is under way or yet to start. */
    fun waitTitle(state: CloneState, repository: String, l10n: OrbitL10n = EN): String =
        l10n.t(if (state == CloneState.CLONING) Projects.runnerCloneCloningRepository else Projects.runnerCloneWaitingRepository,
            mapOf("repository" to repository))

    /**
     * The stage over the waiting card's bar (web `cloneStage`): Queued before the runner starts, Preparing on GitHub until git's first
     * percentage, then Downloading for receiving (the bar's first nine tenths) and Unpacking for resolving deltas.
     */
    fun stage(state: CloneState, progress: Int?, l10n: OrbitL10n = EN): String = when {
        state == CloneState.PENDING -> l10n.t(Sessions.displayQueued)
        progress == null -> l10n.t(Projects.runnerClonePreparing)
        progress < 90 -> l10n.t(Projects.runnerCloneDownloading)
        else -> l10n.t(Projects.runnerCloneUnpacking)
    }

    /** A held session's list line once git has reported a percentage. */
    fun rowLabel(progress: Int, l10n: OrbitL10n = EN): String = l10n.t(Projects.runnerCloneProgress, mapOf("progress" to progress))

    /** Where a held session's clone stands: what is cloning, git's percentage when it has said one (null before), and the state. */
    data class Wait(val state: CloneState, val progress: Int?, val repository: String)

    /**
     * The clone behind a held session, from its detail's `workspace` (repoUrl, cloneState — read at [storedAtMs]) weighed against what the
     * stream [heard]; null unless this is a GitHub clone still PENDING or CLONING (then the plain queued words stand).
     */
    fun wait(workspace: JsonObject?, heard: CloneHeard?, storedAtMs: Long? = null): Wait? {
        fun text(key: String) = (workspace?.get(key) as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotEmpty() }
        val stored = text("cloneState") ?: return null
        val repository = WorkspaceClone.repositoryOf(text("repoUrl")) ?: return null
        val clone = WorkspaceClone.now(stored, heard, storedAtMs) ?: return null
        if (clone.state != CloneState.PENDING && clone.state != CloneState.CLONING) return null
        return Wait(clone.state, clone.progress, repository)
    }
}
