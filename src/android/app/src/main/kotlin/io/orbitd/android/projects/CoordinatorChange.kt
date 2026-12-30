package io.orbitd.android.projects

import io.orbitd.android.composer.LocalManagedRunnerStatus
import io.orbitd.android.composer.ManagedRunner
import io.orbitd.android.composer.ManagedRunnerIdentity
import io.orbitd.android.management.RunnerPage
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.orbitd.android.composer.ProviderEngines
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.i18n.LocalOrbitL10n
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/**
 * Change: where a project is coordinated from (docs/mocks/coordinator-move-workspace/04-change; web `lib/coordinatorWorkspace.ts`,
 * whose words these are). Android has no session Move (decision D2), so every workspace that can take the project takes a new, empty
 * conversation: the server's `POST /projects/:id/coordinator/replace` with `{ workspaceId }` does the work. A workspace it would refuse
 * (disabled, or on no runner) is greyed with the same reason, so the press is not offered where it cannot succeed.
 */
object CoordinatorChange {
    private val en = OrbitL10n(UiLanguage.EN)
    /** The coordinator menu's item. */
    val button get() = en.t(Projects.projectChangeButton)
    val title get() = en.t(Projects.projectChangeTitle)
    val current get() = en.t(Projects.projectChangeCurrent)
    val runnerOffline get() = en.t(Projects.projectRunnerOffline)
    val newConversation get() = en.t(Projects.projectChangeNewConversation)
    val foot get() = en.t(Projects.projectChangeFoot)
    val disabled get() = en.t(Projects.projectWorkspaceDisabled)
    val noRunner get() = en.t(Projects.projectWorkspaceNoRunner)
    val cancel get() = en.t(Common.cancel)

    /** One workspace in the list. [detail] is `<Provider> · <runner>` (the current one's too, tagged
     * [current] beside it), or why nothing can open there ([reason]). */
    data class Row(val workspaceId: String, val name: String, val detail: String, val reason: String?, val current: Boolean, val runnerOffline: Boolean,
                   /** Its runner is the account's managed runner, away: its state (Asleep, Waking up…) in place of [runnerOffline]'s words. */
                   val runnerState: String? = null) {
        /** Only another workspace that can take a new conversation is a press. */
        val pickable get() = !current && reason == null
        /** The row's second line: what a press does, after where (board 04 part 3, Android). */
        val line get() = line(en)
        fun line(l10n: OrbitL10n) = if (pickable) "$detail · ${l10n.t(Projects.projectChangeNewConversation)}" else detail
    }

    /** What the conversation being left behind is, for the confirmation's first paragraph. */
    enum class Outgoing { OPEN, COMPLETED, NONE }

    /** The rows from `GET /workspaces`: the current workspace first, then the rest in the list's own order. [onlineRunnerIds] null is
     * liveness not read yet: no note rather than a wrong one. */
    fun rows(workspaces: List<JsonObject>, currentWorkspaceId: String?, onlineRunnerIds: Set<String>?,
             managed: ManagedRunner.Status? = null, l10n: OrbitL10n = en): List<Row> = workspaces.mapNotNull { w ->
        val id = w.text("id") ?: return@mapNotNull null
        val name = w.text("name") ?: id
        val provider = w.text("lastProvider")?.takeIf { it.isNotEmpty() } ?: ProviderEngines.CLAUDE
        // Orbit Cloud for the account's managed runner ([managed]'s runnerId), as every other place that names a machine.
        val runner = w.obj("runner")?.let { r ->
            RunnerPage.nameOf(w.text("runnerId") ?: r.text("id"), r.text("name"), r.text("displayName"), managed?.runnerId ?: ManagedRunnerIdentity.runnerId)
                .takeIf { it.isNotEmpty() }
        }
        val usual = listOfNotNull(ProviderEngines.cliName(provider), runner).joinToString(" · ")
        if (id == currentWorkspaceId) return@mapNotNull Row(id, name, usual, null, current = true, runnerOffline = false)
        val runnerId = w.text("runnerId")?.takeIf { it.isNotEmpty() }
        val reason = when {
            (w["enabled"] as? JsonPrimitive)?.booleanOrNull == false -> l10n.t(Projects.projectWorkspaceDisabled)
            runnerId == null -> l10n.t(Projects.projectWorkspaceNoRunner)
            else -> null
        }
        val away = reason == null && onlineRunnerIds != null && runnerId !in onlineRunnerIds
        // The managed runner asleep is not offline: the shared state, and a press still opens there (a message wakes it).
        Row(id, name, reason ?: usual, reason, current = false, runnerOffline = away,
            runnerState = if (away) ManagedRunner.row(runnerId, managed, l10n)?.label else null)
    }.sortedByDescending { it.current }

    /** From `GET /projects/:id/coordinator/status`: none when there is no conversation (or it is in the bin), completed when it has
     * finished — as this page's own Start a new coordinator reads it (`ProjectPage.coordinatorFinished`) — else open. */
    fun outgoing(status: JsonObject?): Outgoing {
        val session = status?.obj("coordination")?.obj("session") ?: return Outgoing.NONE
        if (session.text("deletedAt") != null) return Outgoing.NONE
        return if (session.text("lifecycleState") in setOf("COMPLETED", "ARCHIVED")) Outgoing.COMPLETED else Outgoing.OPEN
    }

    fun title(project: String, to: String, l10n: OrbitL10n = en) = l10n.t(Projects.projectChangeConfirmTitle, mapOf("project" to project, "to" to to))

    /** The confirmation's paragraphs (web `changeNewParagraphs` with no reason: without a move there is none to give). */
    fun paragraphs(to: String, from: String?, outgoing: Outgoing, l10n: OrbitL10n = en): List<String> {
        val args = mapOf("to" to to, "from" to (from ?: ""))
        return listOf(
            l10n.t(when (outgoing) {
                Outgoing.OPEN -> if (from != null) Projects.projectChangeCompletesIn else Projects.projectChangeCompletes
                Outgoing.COMPLETED -> if (from != null) Projects.projectChangeStaysIn else Projects.projectChangeStays
                Outgoing.NONE -> Projects.projectChangeOpensEmpty
            }, args),
            l10n.t(Projects.projectChangeTasksKeep),
        )
    }

    fun action(to: String, outgoing: Outgoing, l10n: OrbitL10n = en) =
        l10n.t(if (outgoing == Outgoing.OPEN) Projects.projectChangeCompleteAndStart else Projects.projectChangeStartIn, mapOf("to" to to))
}

/**
 * The list, as a bottom sheet (board 04 part 3): the owner's workspaces, the current one first and not a press, one a new conversation
 * cannot open in greyed with why. The workspaces and runners are read when it opens; a read that fails leaves the list empty and says so.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CoordinatorChangeSheet(api: ProjectApi, currentWorkspaceId: String?, close: () -> Unit, pick: (CoordinatorChange.Row) -> Unit) {
    var rows by remember { mutableStateOf<List<CoordinatorChange.Row>?>(null) }
    val managed = LocalManagedRunnerStatus.current
    var failed by remember { mutableStateOf(false) }
    val l10n = LocalOrbitL10n.current
    LaunchedEffect(api, currentWorkspaceId, managed, l10n) {
        try {
            val workspaces = api.workspaces()
            val online = try { api.runners().filter { it.flag("online") }.mapNotNull { it.text("id") }.toSet() }
                catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
            rows = CoordinatorChange.rows(workspaces, currentWorkspaceId, online, managed, l10n)
        } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { failed = true }
    }
    ModalBottomSheet(onDismissRequest = close, modifier = Modifier.testTag("coordinator-change-sheet")) {
        CoordinatorChangeList(rows, failed, pick)
    }
}

/** The sheet's content. */
@Composable
internal fun CoordinatorChangeList(rows: List<CoordinatorChange.Row>?, failed: Boolean, pick: (CoordinatorChange.Row) -> Unit) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val l10n = LocalOrbitL10n.current
        Text(l10n.t(Projects.projectChangeTitle), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
        when {
            rows == null && failed -> Text(l10n.t(Projects.projectNativeWorkspacesLoadFailed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            rows == null -> CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
            else -> Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(12.dp))) {
                rows.forEachIndexed { index, row ->
                    if (index > 0) HorizontalDivider()
                    Row(Modifier.fillMaxWidth().clickable(enabled = row.pickable) { pick(row) }.alpha(if (row.pickable) 1f else 0.45f)
                        .padding(horizontal = 12.dp, vertical = 10.dp).testTag("coordinator-change:${row.workspaceId}"),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Column(Modifier.weight(1f)) {
                            Text(row.name)
                            Text(row.line(l10n), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (row.runnerOffline) Text(row.runnerState ?: l10n.t(Projects.projectRunnerOffline), Modifier.testTag("coordinator-change-runner:${row.workspaceId}"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (row.current) Text(l10n.t(Projects.projectChangeCurrent), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        Text(l10n.t(Projects.projectChangeFoot), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/**
 * Start a new coordinator as a New Session draft (board coordinator-replace-model ⑦; web `?intent=coordinator`, iOS
 * `CoordinatorDraftCopy`): the ordinary draft, framed as the project's next coordinator. Nothing ends until its Send, which replaces
 * the coordinator on what the draft picked, with the draft as its first instruction.
 */
object CoordinatorDraft {
    fun banner(project: String) = "◧ This starts a new coordinator for $project"
    const val detail = "— the current one is completed when you send. Pick what it runs on above, and say what it should pick up first"
    /** The banner's ✕: the draft is left, and the coordinator stays as it is. */
    const val keep = "Keep the current coordinator"
    /** The first instruction the draft opens with, the project as a `#` reference: ready to send. */
    fun takeOverPrompt(project: String) =
        "#$project Take over coordinating this project: read where it stands, report it, and carry on from there."
}
