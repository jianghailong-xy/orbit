package io.orbitd.android.tasks

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.cards.EvidenceFilesArea
import io.orbitd.android.cards.EvidenceFilesSheet
import io.orbitd.android.cards.EvidenceFilesStore
import io.orbitd.android.cards.LocalEvidenceFiles
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.text.ReaderResources
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.serialization.json.*

// A task's completion evidence as the task page shows it (docs/mocks/task-evidence-card): what the work came to and what is not
// proven, with everything it cites one press away in Details. Web's `TaskEvidence.tsx`, OrbitApp's `TaskEvidenceViews.swift`.

/** What the card says after its decision: the outcome, any check that failed, what is not proven, and the way to the rest. */
@Composable
internal fun TaskEvidenceBody(row: JsonObject, details: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val words = TaskDetailWords(l10n)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val gaps = evidenceGaps(row)
    val counts = TaskDetailLogic.evidenceCounts(row, l10n)
    var allGaps by rememberSaveable(row.text("taskId"), evidenceRevision(row)) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        TaskDetailLogic.evidenceSummary(row).takeIf { it.isNotEmpty() }?.let {
            Text(it, Modifier.testTag("task-evidence-summary"), style = MaterialTheme.typography.bodyMedium, maxLines = 6, overflow = TextOverflow.Ellipsis)
        }
        EvidenceChecks(row, ::evidenceCheckFailed)
        if (gaps.isNotEmpty()) {
            HorizontalDivider()
            Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(words.notProven, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                Text("${gaps.size}", style = MaterialTheme.typography.labelMedium, color = muted)
            }
            gaps.take(if (allGaps) gaps.size else EVIDENCE_GAPS_SHOWN).forEach { EvidenceGap(it, if (allGaps) Int.MAX_VALUE else 2) }
            if (TaskDetailLogic.evidenceGapsFold(gaps)) TextButton(onClick = { allGaps = !allGaps }, Modifier.testTag("task-evidence-gaps-more"),
                contentPadding = PaddingValues(0.dp)) {
                Text(if (allGaps) words.showLess else if (gaps.size > EVIDENCE_GAPS_SHOWN) words.showAll(gaps.size) else words.showMore,
                    fontWeight = FontWeight.SemiBold)
            }
        }
        HorizontalDivider()
        Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = details).heightIn(min = 48.dp).testTag("task-evidence-details"),
            verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(words.evidenceDetails, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                if (counts.isNotEmpty()) Text(counts, style = MaterialTheme.typography.labelMedium, color = muted)
            }
            Text("›", color = muted)
        }
    }
}

@Composable
private fun EvidenceGap(text: String, lines: Int = Int.MAX_VALUE) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        Text("•", style = MaterialTheme.typography.bodySmall, color = muted)
        Text(text, style = MaterialTheme.typography.bodySmall, color = muted, maxLines = lines, overflow = TextOverflow.Ellipsis)
    }
}

/** The checks [kept] takes, one a line. */
@Composable
private fun EvidenceChecks(row: JsonObject, kept: (JsonObject) -> Boolean) {
    val l10n = LocalOrbitL10n.current
    TaskDetailLogic.evidenceChecks(row, kept).forEach { (index, check) ->
        val failed = evidenceCheckFailed(check)
        val passed = (check["succeeded"] as? JsonPrimitive)?.booleanOrNull == true
        Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            Text(if (failed) "✕" else if (passed) "✓" else "•", Modifier.width(14.dp), fontWeight = FontWeight.Bold,
                color = if (failed) MaterialTheme.colorScheme.error else if (passed) LocalOrbitColors.current.success else MaterialTheme.colorScheme.onSurfaceVariant)
            SelectionContainer { Text(TaskDetailLogic.evidenceCheckText(row, index, l10n), style = MaterialTheme.typography.bodySmall,
                fontFamily = if (check.text("kind") == "TOOL_CALL") FontFamily.Monospace else null) }
        }
    }
}

/** Everything one version submitted, whole: a sheet from the bottom, as the Evidence files page it opens. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TaskEvidenceDetails(app: OrbitApplication, handle: SessionHandle, task: String, row: JsonObject, open: (OrbitRoute) -> Unit, close: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val words = TaskDetailWords(l10n)
    val revision = evidenceRevision(row)
    val page = rememberSaveable(task, revision) { mutableStateOf<String?>(null) }
    val files = remember(handle, task, revision) { EvidenceFilesStore(app.session, handle, app.processScope, page) }
    val resources = LocalReaderResources.current ?: remember(handle) { ReaderResources(app.session, handle) }
    val checks = row.obj("evidence")?.objects("checks").orEmpty()
    fun has(vararg kinds: String) = checks.any { it.text("kind") in kinds }
    CompositionLocalProvider(LocalEvidenceFiles provides files, LocalReaderResources provides resources) {
        ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(words.evidenceHeading, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                IconButton(onClick = close, Modifier.testTag("task-evidence-page:close")) { Icon(painterResource(R.drawable.ic_close), l10n.t(Common.close)) }
            }
            HorizontalDivider()
            LazyColumn(Modifier.fillMaxWidth().fillMaxHeight().testTag("task-evidence-page"), contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp)) {
                item { Text(TaskDetailLogic.evidenceMeta(row, { iso -> iso?.let { TaskTime.relative(it, l10n = l10n) }.orEmpty() }, l10n, LocalAccounts.current.reader),
                    style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                fun part(title: String, content: @Composable () -> Unit) = item(key = title) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                        content()
                    }
                }
                fun whole(title: String, text: String?) = text?.trim()?.takeIf { it.isNotEmpty() }?.let {
                    part(title) { SelectionContainer { Text(it, style = MaterialTheme.typography.bodyMedium) } }
                }
                whole(words.evidenceNoteTitle, row.obj("decision")?.text("note"))
                whole(words.evidenceClaimTitle, row.obj("evidence")?.text("claim"))
                evidenceGaps(row).takeIf { it.isNotEmpty() }?.let { gaps -> part(words.notProven) { gaps.forEach { EvidenceGap(it) } } }
                if (has("FILE")) part(words.evidenceFilesTitle) { EvidenceFilesArea("task-evidence", task, revision, row.objects("citations")) }
                if (has("COMMIT", "ARTIFACT")) part(words.evidenceCommitsTitle) { EvidenceChecks(row) { it.text("kind") in setOf("COMMIT", "ARTIFACT") } }
                if (has("TOOL_CALL")) part(words.evidenceRunsTitle) { EvidenceChecks(row) { it.text("kind") == "TOOL_CALL" } }
            }
        }
        if (files.openCard != null) EvidenceFilesSheet(files, task, revision, row.objects("citations"), resources, open)
    }
}
