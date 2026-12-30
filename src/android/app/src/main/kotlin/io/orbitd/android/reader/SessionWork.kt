package io.orbitd.android.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.SessionState
import io.orbitd.android.directory.DirectoryApi
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.text.*
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*

/**
 * What Session details showed until Settings took it in (Info → Worktree and background jobs): the session's worktree and git
 * state, its changed files and their diff, and its background work. A page of the Settings page, which draws its bar.
 */
@Composable
internal fun SessionWorkContent(session: SessionState, api: DirectoryApi, modifier: Modifier = Modifier) {
    val detail = session.snapshot?.detail ?: return
    val activity = LocalTaskActivity.current
    val l10n = LocalOrbitL10n.current
    var diff by remember { mutableStateOf(false) }
    LazyColumn(modifier.testTag("session-work"), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Text(l10n.t(Projects.workWorktreeGit), style = MaterialTheme.typography.titleMedium)
            SelectionContainer { Column {
                listOf("branch" to Projects.workBranchLine, "worktreeBranch" to Projects.workWorktreeBranchLine,
                    "baseSha" to Projects.workBaseCommitLine, "mergeTarget" to Projects.workMergeTargetLine,
                    "isolationStatus" to Projects.workWorktreeStatusLine, "worktreeDirty" to Projects.workUncommittedLine,
                    "branchMerged" to Projects.workBranchMergedLine).forEach { (key, label) ->
                    detail.string(key)?.let { Text(l10n.t(label, mapOf("value" to it))) }
                }
                if (detail.string("branch").isNullOrEmpty()) Text(l10n.t(Projects.workNoBranch))
            } }
            TextButton(enabled = session.fresh, onClick = { diff = true }) { Text(l10n.t(Projects.workViewDiff)) }
        }
        val files = (detail["changedFiles"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
        items(files, key = { it.string("path").orEmpty() }) { f -> Text("${f.string("path")}  +${f.string("additions") ?: "0"} −${f.string("deletions") ?: "0"}") }
        item { Text(l10n.t(Projects.workBackground), style = MaterialTheme.typography.titleMedium) }
        val background = session.snapshot?.background.orEmpty()
        if (background.isEmpty()) item { Text(l10n.t(Projects.workNoBackground)) }
        items(background, key = { it.string("toolUseId") ?: it.string("shellId") ?: it.string("id").orEmpty() }) { job ->
            Column {
                // An async agent or a workflow rather than a shell: named by kind, and opening to its progress.
                val kind = job.string("kind").takeIf { it == "agent" || it == "workflow" }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    kind?.let { Text(l10n.t(if (it == "workflow") Sessions.transcriptToolWorkflow else Sessions.approvalAgent), Modifier.background(MaterialTheme.colorScheme.surfaceVariant)
                        .padding(horizontal = 5.dp, vertical = 1.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.labelSmall) }
                    Text(job.string("description") ?: job.string("command") ?: l10n.t(Sessions.consoleHandoffWaitJob))
                }
                Text(job.string("status") ?: l10n.t(Projects.workNoEnd), style = MaterialTheme.typography.bodySmall)
                if (kind != null) {
                    val progress = activity?.progress(job.string("toolUseId")) ?: TaskProgress.from(job["progress"])
                    // Where a running workflow is, or what a running agent is on — the row's second line.
                    if (job.string("status") == "running") progress?.let(TaskProgressCopy::trayLine)?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    var open by rememberSaveable(job.string("toolUseId")) { mutableStateOf(false) }
                    TextButton(onClick = { open = !open }) { Text(l10n.t(if (open) Projects.workHideProgress else Projects.workShowProgress)) }
                    if (open) if (progress != null) TaskProgressView(progress)
                        else Text(l10n.t(Sessions.transcriptNoProgress), style = MaterialTheme.typography.bodySmall)
                } else {
                    val live = session.transcript.backgroundOutputs[job.string("toolUseId")]
                        ?: session.transcript.backgroundOutputs[job.string("shellId")]
                    val output = live?.string("content") ?: live?.string("output") ?: live?.string("chunk") ?: live?.string("text") ?: job.string("latestOutput")
                    output?.let { CodeText(it) }
                }
            }
        }
    }
    if (diff && session.fresh) DiffDialog(session.id, api) { diff = false }
}

@Composable
private fun DiffDialog(id: String, api: DirectoryApi, close: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    var patches by remember { mutableStateOf<List<JsonObject>?>(null) }
    var error by remember { mutableStateOf(false) }
    var retry by remember { mutableIntStateOf(0) }
    LaunchedEffect(id, retry) {
        error = false
        try { patches = (api.objectRead(listOf("sessions", id, "diff"))["patches"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>() }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { patches = null; error = true }
    }
    val displayed = patches
    Dialog(close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize().safeDrawingPadding()) { Column(Modifier.padding(16.dp)) {
            TextButton(onClick = close) { Text(l10n.t(Projects.workCloseDiff)) }
            if (error) TextButton(onClick = { retry++ }) { Text(l10n.t(Projects.workDiffFailed)) }
            else if (displayed == null) CircularProgressIndicator()
            LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (displayed?.isEmpty() == true) item { Text(l10n.t(Sessions.consoleDiffNone)) }
                items(displayed.orEmpty(), key = { it.string("path").orEmpty() }) { patch ->
                    Text(patch.string("path").orEmpty(), style = MaterialTheme.typography.titleMedium)
                    val text = patch.string("patch")
                    if (text != null) CodeText(text, "diff") else Text(l10n.t(if (patch.string("truncated") == "true") Projects.worktreeDiffTooLarge else Projects.workDiffBinaryOrNone))
                }
            }
        } }
    }
}
