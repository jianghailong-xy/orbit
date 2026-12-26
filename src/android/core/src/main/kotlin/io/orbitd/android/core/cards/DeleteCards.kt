package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonObject

/** One workspace deleted with a runner: what the owner may not have had in mind. */
data class DeleteWorkspace(val name: String, val workDir: String?)

/**
 * What a delete would take away, read off the card the server filed for it (OrbitKit `DeleteApprovalPreview`, web `deleteInput`).
 * The asker sends only an id: the name, where it stands and what goes with it are the server's own reading
 * (`runner-api/runner-delete-approval.ts`), so a card cannot name one machine and delete another.
 */
data class DeleteCard(val isRunner: Boolean, val name: String, val online: Boolean = false, val lastHeartbeatAt: String? = null,
    val host: String? = null, val workDir: String? = null, val workspaces: List<DeleteWorkspace> = emptyList(), val workspaceImpact: String? = null)

/** The delete cards' names and words. The server deletes only on a card a person answered, so there is no standing yes to offer. */
object DeleteCards {
    const val runnerTool = "orbit_runner_delete"
    const val workspaceTool = "orbit_agent_delete"
    val goesWith: String get() = englishWords.t(Sessions.approvalDeleteGoesWith)
    val noWorkspaces: String get() = englishWords.t(Sessions.approvalDeleteNoWorkspaces)
    val runnerNote: String get() = englishWords.t(Sessions.approvalDeleteRunnerNote)
    val workspaceNote: String get() = englishWords.t(Sessions.approvalDeleteWorkspaceNote)

    fun title(tool: String, l10n: OrbitL10n = englishWords) =
        l10n.t(if (tool == runnerTool) Sessions.approvalDeleteRunnerTitle else Sessions.approvalDeleteWorkspaceTitle)

    /** The runner a workspace is on. */
    fun onRunner(host: String?, l10n: OrbitL10n = englishWords) =
        host?.let { l10n.t(Sessions.approvalOnRunner, mapOf("runner" to it)) } ?: l10n.t(Sessions.approvalOnNoRunner)

    fun read(tool: String, input: JsonObject): DeleteCard {
        fun JsonObject.filled(key: String) = text(key)?.takeIf { it.isNotEmpty() }
        if (tool != runnerTool) return DeleteCard(false, input.filled("name").orEmpty(), workDir = input.filled("workDir"),
            host = input.obj("runner")?.let { it.filled("displayName") ?: it.filled("name") })
        return DeleteCard(true, input.filled("displayName") ?: input.filled("name").orEmpty(), input.flag("online"), input.filled("lastHeartbeatAt"),
            workspaceImpact = input.filled("workspaceImpact"), workspaces = input.objects("workspaces").map { DeleteWorkspace(it.text("name").orEmpty(), it.filled("workDir")) })
    }
}
