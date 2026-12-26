package io.orbitd.android.cards

import io.orbitd.android.core.cards.EvidenceFileWords
import io.orbitd.android.core.cards.EvidenceRestartWords
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.RunnerCopy
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.text.*
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.serialization.json.*

/** [recorded]: drawn in a review as the record this window's press made of it — what the press made past is left out. */
@Composable
internal fun CardBody(card: InteractionCard, open: (String) -> Unit, owner: OwnerForm? = null, reopen: (() -> Unit)? = null,
    recorded: Boolean = false, asked: InteractionCard = card, hooksFileOpen: Boolean = false) {
    val l10n = LocalOrbitL10n.current
    val row = card.source
    // The owner-confirmation card draws its question, its receipt and a reviewer's return itself (A08-1).
    if (card.family == CardFamily.OWNER_CONFIRMATION && card.context.text("ownerCard") != null) { OwnerCardBody(card, open, owner, reopen, recorded); return }
    if (card.key.startsWith("receipt:")) {
        CardFields(row, listOf("title", "decision", "decidedAt", "decidedByType", "note", "report", "review", "answers", "reason", "problems", "resultingSeal"), open)
        // The one way to an older version's files, and so to where they are seen to expire: the latest version's do not (§2.8), and only
        // the latest is ever a card. Read when it is pressed: a receipt rides every read of the conversation, and reads nothing itself.
        if (card.family == CardFamily.EVIDENCE && row.flag("citesFiles")) LocalEvidenceFiles.current?.let { files ->
            OutlinedButton(onClick = { files.open(card.key) }, Modifier.testTag("${card.key}:files")) {
                Text(EvidenceFileWords(l10n).title)
                Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.padding(start = 4.dp).size(14.dp))
            }
        }
        return
    }
    when (card.family) {
        CardFamily.PROVIDER -> ProviderWriteCardBody(ProviderWriteCards.read(row.text("toolName").orEmpty(), row.obj("input") ?: JsonObject(emptyMap()), l10n))
        CardFamily.TOOL -> {
            val input = row.obj("input") ?: JsonObject(emptyMap())
            if (row.text("toolName") == ApprovalRules.mergeCheckChange) { IntegrationCheckBody(input); return }
            if (row.text("toolName") == SkipMergeCheckCards.tool) { SkipMergeCheckCardBody(SkipMergeCheckCards.read(input), open); return }
            if (ToolCalls.plain(row.text("toolName").orEmpty())) { ToolCallBody(card, open); return }
            input.text("command")?.let { CodeText(it, "sh") }
            if (input.text("command") == null) listOf("file_path", "notebook_path", "url", "pattern", "path").firstNotNullOfOrNull { input.text(it) }?.let { Text(it) }
            DetailFold(l10n.t(Sessions.approvalToolParameters)) { CodeText(input.toString(), "json") }
        }
        CardFamily.QUESTION -> Unit // The exact questions and options are drawn by the form.
        CardFamily.PLAN -> MarkdownText(row.obj("input")?.text("plan") ?: l10n.t(Sessions.approvalPlanReady), open = open)
        CardFamily.CREATE -> {
            val input = row.obj("input") ?: JsonObject(emptyMap())
            Text(input.text("title") ?: "", style = MaterialTheme.typography.titleSmall)
            input.obj("preview")?.let { ImpactRows(it) }
            val isTask = row.text("toolName") == "orbit_task_create"
            if (isTask) {
                val list = input.obj("preview")?.objects("lists")?.firstOrNull()?.text("title")?.takeIf { it.isNotBlank() }
                    ?: input.text("listTitle")?.takeIf { it.isNotBlank() }
                list?.let { Text(l10n.t(Sessions.approvalCreateInto, mapOf("list" to it))) }
                // A task that starts on a condition (condition-triggers board frame 2): what it waits for, how it is checked and the
                // command, what it reads today, and what happens if it never holds.
                io.orbitd.android.core.schedule.StartWhenCardLines.ofCreateInput(input)?.let { io.orbitd.android.schedule.StartWhenLines(it) }
            }
            CardFields(input, if (isTask) listOf("projectTitle", "completionCriterion") else listOf("projectTitle", "listTitle", "completionCriterion"), open)
            input.text("description")?.let { DetailFold(l10n.t(Sessions.approvalWorkspaceDescription)) { MarkdownText(it, open = open) } }
            input.text("goal")?.let { DetailFold(l10n.t(Sessions.approvalCreateGoal)) { MarkdownText(it, open = open) } }
            Field(l10n.t(Sessions.approvalCreateDoneWhen), input["acceptanceCriteria"], open)
            Field(l10n.t(Sessions.approvalCreateDoneWhen), input["acceptanceCriteriaItems"], open)
            if (row.text("toolName") == "orbit_project_create") Text(l10n.t(Sessions.approvalCreateCriteriaNote), style = MaterialTheme.typography.bodySmall)
        }
        // A batch the server previewed is drawn by its review (`BatchReviewBody`); this is the one it did not.
        CardFamily.BATCH -> Text(l10n.t(Sessions.approvalBatchUnreadable))
        CardFamily.DAG -> row.obj("input")?.obj("preview")?.let { preview ->
            Text(preview.text("listTitle") ?: l10n.t(Sessions.approvalDagDependencies), style = MaterialTheme.typography.titleSmall)
            Text(l10n.t(Sessions.approvalDagEdges, mapOf("before" to (preview.number("edgesBefore") ?: "?"), "after" to (preview.number("edgesAfter") ?: "?"))))
            preview.objects("ops").forEach {
                val line = l10n.t(if (it.text("op") == "add") Sessions.approvalDagWaitsOn else Sessions.approvalDagNoLongerWaitsOn,
                    mapOf("task" to it.text("taskTitle").toString(), "dependency" to it.text("dependsOnTitle").toString()))
                Text(if (it.flag("noop")) l10n.t(Sessions.approvalDagAlreadySoLine, mapOf("line" to line)) else line)
            }
            CardFields(preview, listOf("becomingRunnable", "becomingManual", "becomingBlocked", "cycle"), open)
            Field(l10n.t(Sessions.approvalNote), row.obj("input")?.get("note"), open)
        }
        CardFamily.BLOCKER -> row.obj("input")?.let { input ->
            Field(l10n.t(Common.project), input["projectTitle"], open)
            input.obj("blocker")?.let { CardFields(it, listOf("kind", "subjectTitle", "requiredAction"), open) }
            Field(l10n.t(Sessions.approvalBlockerReason), input["reason"], open)
        }
        CardFamily.DELETE -> DeleteCardBody(DeleteCards.read(row.text("toolName").orEmpty(), row.obj("input") ?: JsonObject(emptyMap())))
        CardFamily.AGY_HOOKS_TRUST -> HooksTrustBody(AgyHooksTrust.read(row.obj("input") ?: JsonObject(emptyMap())), hooksFileOpen)
        CardFamily.WORKSPACE_WRITE -> {
            val input = row.obj("input") ?: JsonObject(emptyMap())
            // A server that predates this card files what the asker sent: all of it, or the card would ask for a yes with nothing on it.
            if (input.obj("changes") == null) CodeText(input.toString(), "json")
            else WorkspaceWriteCardBody(WorkspaceWriteCards.read(row.text("toolName").orEmpty(), input, l10n))
        }
        CardFamily.EVIDENCE -> {
            Text(row.text("title") ?: "", style = MaterialTheme.typography.titleSmall)
            Text(EvidenceDecisionLine.revisionLine(row, l10n = l10n), style = MaterialTheme.typography.labelMedium)
            Field(l10n.t(Sessions.approvalEvidenceCriterion), row.obj("criterion")?.get("text"), open)
            // What the evidence is, right under what it is measured against, and only when this version cites a file (§2.6).
            EvidenceFilesArea(card)
            Field(l10n.t(Sessions.approvalEvidenceClaim), row["claim"], open)
            Field(l10n.t(Sessions.approvalEvidenceGaps), row["gaps"], open)
            Text(l10n.t(Sessions.approvalEvidenceCitations), style = MaterialTheme.typography.titleSmall)
            row.objects("citations").forEach { citation ->
                Text("${citation.text("kind")}: ${citation.text("label") ?: citation.text("ref")}")
                Text(if (citation.flag("resolved")) l10n.t(Sessions.approvalEvidenceFound)
                    else l10n.t(Sessions.approvalEvidenceNotFound, mapOf("reason" to (citation.text("reason") ?: l10n.t(Sessions.approvalEvidenceUnresolved)))), style = MaterialTheme.typography.bodySmall)
            }
            // A row that offers Restart the task names no required action of somebody else's (§3.3): the owner reads why it cannot
            // be decided, then the one move that is theirs.
            val restart = EvidenceRestart.offered(row)
            row.obj("decidability")?.takeIf { !it.flag("decidable") }?.let {
                CardFields(it, if (restart) listOf("refusal") else listOf("refusal", "requiredAction"), open)
            }
            row.obj("independence")?.takeIf { !it.flag("independent") }?.let { CardFields(it, listOf("disqualification", "requiredAction"), open) }
            if (restart) Text(EvidenceRestartWords(l10n).explanation, Modifier.testTag("evidence-restart-explanation"))
        }
        CardFamily.OWNER_CONFIRMATION -> OwnerCardBody(card, open, owner, reopen, recorded)
        CardFamily.CRITERIA_CHANGE -> {
            CardFields(row, listOf("filedAt", "baselineSeal", "currentSeal"), open)
            row.obj("diff")?.objects("entries")?.forEach { entry ->
                Text("${entry.number("ordinal") ?: ""} · ${entry.text("change") ?: ""}", style = MaterialTheme.typography.titleSmall)
                val rewrites = entry.objects("rewrites")
                if (rewrites.isEmpty()) {
                    Field(l10n.t(Sessions.approvalCriteriaOnRecord), entry["onRecord"], open)
                    Field(l10n.t(Sessions.approvalCriteriaProposed), entry["proposed"], open)
                } else rewrites.forEach { rewrite ->
                    Text(fieldLabel(rewrite.text("field") ?: "", l10n), style = MaterialTheme.typography.labelMedium)
                    Text(buildAnnotatedString {
                        rewrite.objects("segments").forEach { segment ->
                            val style = when (segment.text("side")) {
                                "REMOVED", "removed" -> SpanStyle(textDecoration = TextDecoration.LineThrough)
                                "ADDED", "added" -> SpanStyle(textDecoration = TextDecoration.Underline)
                                else -> SpanStyle()
                            }
                            withStyle(style) { append(segment.text("text") ?: "") }
                        }
                    })
                }
            }
            row.obj("decidability")?.takeIf { !it.flag("decidable") }?.let { CardFields(it, listOf("refusal", "requiredAction"), open) }
        }
        CardFamily.ACCEPTANCE -> {
            Text(card.context.text("title") ?: "", style = MaterialTheme.typography.titleSmall)
            card.context.objects("acceptanceCriteriaItems").forEach { criterion ->
                Text("${criterion.number("ordinal") ?: ""}. ${criterion.text("text") ?: ""}")
                Field(l10n.t(Sessions.approvalCriteriaVerification), criterion["verificationMethod"], open)
            }
            row.obj("currentVersion")?.text("digest")?.let { Text(l10n.t(Sessions.approvalReceiptSeal, mapOf("seal" to it.take(8))), style = MaterialTheme.typography.labelMedium) }
            CardFields(row, listOf("changesSinceConfirmed"), open)
            // The confirmation before this one is not what its record says.
            if (!recorded) row.obj("confirmation")?.let { recorded ->
                Field(l10n.t(Sessions.approvalCriteriaConfirmedAt), recorded["confirmedAt"], open)
                DetailFold(l10n.t(Sessions.approvalCriteriaConfirmedFold)) { CardFields(recorded, listOf("criteriaMaterial", "startedWith"), open) }
            }
        }
        CardFamily.START -> Unit // Drawn whole by the start card (projects/StartProjectCard.kt `CoordinatorStartCard`).
        CardFamily.OWNER_QUESTION -> {
            // A linked file is a link first (the web card's `linkQuestionFiles`): a bare id, or one a translation flattened
            // into prose, draws as the file it names — tappable — rather than as an id nobody can open.
            row.obj("question")?.text("question")?.let { text ->
                val original = asked.source.obj("question")?.text("question") ?: text
                Field(l10n.t(Sessions.approvalQuestion), JsonPrimitive(CoordinatorQuestions.linkFiles(original, text, l10n)), open)
            }
            CardFields(row, listOf("detailLine", "waitingSince"), open)
            row.obj("question")?.let { CardFields(it, listOf("blocksTaskIds", "ifUnanswered"), open) }
        }
        CardFamily.EXCEPTION -> Unit // Drawn whole by the exception card (`ExceptionCard`, A08-17).
        CardFamily.QUESTION_RECORD -> Unit // Drawn whole by the record card and its replay (`QuestionRecordCard`, A08-13).
        CardFamily.PROMOTION -> CardFields(row, listOf("state", "sourceRef", "sourceSha", "upstreamRef", "commitsAhead", "filesChanged", "tasks", "checks", "conflicts", "recheck", "execution", "merged"), open)
        CardFamily.WIKI -> CardFields(row, listOf("op", "entryId", "baseRevision", "payload", "similar", "tainted", "decision", "reason", "change", "facts", "version", "categories", "docs", "gate", "sources", "summary", "fields", "trust", "revert"), open)
        CardFamily.BACKGROUND -> CardFields(row, listOf("state", "predicate", "targets", "matches", "expiryDeliveries", "expiresAt"), open)
        CardFamily.REVIEW, CardFamily.SESSION_REQUEST -> CardFields(row, row.keys.filterNot { it.endsWith("Token") }, open)
        CardFamily.COORDINATOR_QUEUE -> Unit
    }
}

@Composable
private fun HooksTrustBody(input: AgyHooksTrustCard, fileOpen: Boolean) {
    val l10n = LocalOrbitL10n.current
    val caption = MaterialTheme.typography.labelMedium
    val small = MaterialTheme.typography.bodySmall
    Text(AgyHooksTrust.lead(input.path, l10n))
    input.hooks.forEach { hook ->
        Text(AgyHooksTrust.before(hook, l10n), style = caption)
        Text(hook.command, style = small, fontFamily = FontFamily.Monospace)
    }
    if (input.executables.isNotEmpty()) {
        Text(l10n.t(Sessions.agyHooksTrustPinned), style = caption)
        input.executables.forEach { exe ->
            Text("${exe.path} sha256 ${AgyHooksTrust.shortSha256(exe.sha256)}", style = small)
        }
    }
    if (fileOpen) {
        Text("${input.path} · sha256 ${AgyHooksTrust.shortSha256(input.sha256)}", style = caption)
        Text(input.content, style = small, fontFamily = FontFamily.Monospace)
    }
    Text(l10n.t(Sessions.agyHooksTrustFootnote), style = small, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** Where it stands: a runner in the runner list's own words, so it reads the same on its card as on its row; the runner a workspace is on. */
internal fun deleteStatus(delete: DeleteCard, nowMs: Long, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = when {
    !delete.isRunner -> DeleteCards.onRunner(delete.host, l10n)
    delete.online -> l10n.t(Settings.runnerOnline)
    delete.lastHeartbeatAt != null -> RunnerCopy.offlineLastSeen(ApprovalWords.ago(RunnerPage.ago(delete.lastHeartbeatAt, nowMs), l10n), l10n)
    else -> l10n.t(Settings.runnerOffline)
}

/**
 * What a delete takes away (iOS `ToolApprovalCard`'s delete branch, web `DeleteBody`): the name on its own row, where it stands, and
 * for a runner every workspace that goes with it, by name. With none the card says so: an empty place reads as a list that failed to load.
 */
@Composable
private fun DeleteCardBody(delete: DeleteCard) {
    val l10n = LocalOrbitL10n.current
    val small = MaterialTheme.typography.bodySmall
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Text(delete.name, style = MaterialTheme.typography.titleSmall)
    Text(deleteStatus(delete, System.currentTimeMillis(), l10n), style = small, color = muted)
    delete.workDir?.let { Text(it, style = small, color = muted, fontFamily = FontFamily.Monospace) }
    if (delete.isRunner && delete.workspaceImpact == null && delete.workspaces.isEmpty()) Text(l10n.t(Sessions.approvalDeleteNoWorkspaces), style = small, color = muted)
    if (delete.workspaces.isNotEmpty()) {
        Text(l10n.t(Sessions.approvalDeleteGoesWith), style = MaterialTheme.typography.labelMedium)
        delete.workspaces.forEach { workspace ->
            Text("− ${workspace.name}", style = MaterialTheme.typography.bodyMedium)
            workspace.workDir?.let { Text(it, style = small, color = muted, fontFamily = FontFamily.Monospace) }
        }
    }
    Text(if (delete.isRunner) delete.workspaceImpact ?: l10n.t(Sessions.approvalDeleteRunnerNote) else l10n.t(Sessions.approvalDeleteWorkspaceNote), style = small, color = muted)
}

/**
 * What a workspace write does (iOS `ToolApprovalCard`'s write branch, web `WorkspaceWriteBody`): the name on its own row, where it
 * stands, each variable by name and value, what a write of the variables takes away, then the rest of what changes. A value is on its
 * own block in full, with no line limit: a value cut short would be a yes to something nobody read.
 */
@Composable
private fun WorkspaceWriteCardBody(write: WorkspaceWriteCard) {
    val l10n = LocalOrbitL10n.current
    val small = MaterialTheme.typography.bodySmall
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val caption = MaterialTheme.typography.labelMedium
    @Composable fun Block(text: String) = Text(text, style = small, fontFamily = FontFamily.Monospace)
    Text(write.name, style = MaterialTheme.typography.titleSmall)
    Text(DeleteCards.onRunner(write.host, l10n), style = small, color = muted)
    write.workDir?.let { Block(it) }
    write.env?.let { env ->
        Text(l10n.t(Sessions.approvalWorkspaceVariables), style = caption)
        if (env.isEmpty()) Text(l10n.t(Sessions.approvalWorkspaceNoVariables), style = small, color = muted)
        env.forEach { Block(it.line) }
    }
    if (write.envRemoved.isNotEmpty()) {
        Text(l10n.t(Sessions.approvalWorkspaceVariablesRemoved), style = caption)
        write.envRemoved.forEach { Block(it) }
    }
    write.fields.forEach { field ->
        Text(field.caption, style = caption)
        Block(field.value)
    }
    Text(l10n.t(Sessions.approvalWorkspaceNote), style = small, color = muted)
}

/**
 * What a provider write sets (iOS `ToolApprovalCard`'s provider branch, web `ProviderWriteBody`): the provider's name on its own row,
 * each field it writes by caption, the model list one model a row with its window and the default marked, then what it leaves alone.
 * The key is never a value here: the runner files only that one is set.
 */
@Composable
private fun ProviderWriteCardBody(write: ProviderWriteCard) {
    val l10n = LocalOrbitL10n.current
    val small = MaterialTheme.typography.bodySmall
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val caption = MaterialTheme.typography.labelMedium
    if (write.name.isNotEmpty()) Text(write.name, style = MaterialTheme.typography.titleSmall,
        fontFamily = if (write.tool == ProviderWriteCards.createTool) null else FontFamily.Monospace)
    write.fields.forEach { field ->
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(field.caption, style = small, color = muted)
            Text(field.value, Modifier.weight(1f), style = small, fontFamily = if (field.mono) FontFamily.Monospace else null)
        }
    }
    write.models?.let { models ->
        Text(l10n.t(if (write.tool == ProviderWriteCards.updateTool) Sessions.approvalProviderModelsReplace else Sessions.approvalProviderModels), style = caption)
        models.forEach { model ->
            Column {
                Text(buildAnnotatedString {
                    withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(model.value) }
                    if (model.isDefault) withStyle(SpanStyle(color = muted)) { append("  " + l10n.t(Sessions.approvalProviderIsDefault)) }
                }, style = small)
                if (model.detail.isNotEmpty()) Text(model.detail, style = small, color = muted)
            }
        }
    }
    ProviderWriteCards.note(write.tool, l10n)?.let { Text(it, style = small, color = muted) }
}

/**
 * What a skip lets through (iOS `ToolApprovalCard`'s skip branch, web `SkipMergeCheckBody`): the task's name on the row under the
 * heading, its project, the command that will not run whole and selectable — the decision is about that command — what it said, the
 * agent's reason, and that it is this landing only.
 */
@Composable
private fun SkipMergeCheckCardBody(skip: SkipMergeCheckCard, open: (String) -> Unit) {
    val small = MaterialTheme.typography.bodySmall
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val l10n = LocalOrbitL10n.current
    val words = remember(l10n.language) { SkipMergeCheckWords(l10n) }
    Text(skip.taskLine(l10n), style = MaterialTheme.typography.titleSmall)
    skip.projectLine(l10n)?.let { Text(it, style = small, color = muted) }
    Text(words.commandCaption, style = small, color = muted)
    SelectionContainer { Text(skip.checkCommand, style = small, fontFamily = FontFamily.Monospace) }
    if (skip.failure.isNotEmpty()) Text(skip.failure, style = small, color = muted)
    Text(words.reasonCaption, style = small, color = muted)
    if (skip.reason.isNotEmpty()) MarkdownText(skip.reason, open = open)
    Text(skip.note(l10n), style = small, color = muted)
}

@Composable
internal fun CardFields(source: JsonObject, fields: List<String>, open: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    fields.forEach { key -> Field(fieldLabel(key, l10n), source[key], open) }
}

@Composable
internal fun Field(label: String, value: JsonElement?, open: (String) -> Unit) {
    if (value == null || value == JsonNull || value is JsonArray && value.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium)
        when (value) {
            is JsonPrimitive -> if (value.isString) MarkdownText(value.content, open = open) else Text(value.content)
            is JsonArray -> value.forEachIndexed { index, child ->
                when (child) {
                    is JsonObject -> { if (value.size > 1) Text("${index + 1}."); CardFields(child, child.keys.toList(), open) }
                    else -> Text((child as? JsonPrimitive)?.content ?: child.toString())
                }
            }
            is JsonObject -> CardFields(value, value.keys.filterNot { it in setOf("commitToken", "ctaToken") }, open)
        }
    }
}

/** A field by the name the server gives it: the ones the cards list are in the UI language, any other is its key spelt out. */
internal fun fieldLabel(key: String, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = fieldKeys[key]?.let { l10n.t(it) }
    ?: key.replace(Regex("([a-z])([A-Z])"), "$1 $2").replace('_', ' ').replaceFirstChar { it.uppercase() }

private val fieldKeys = mapOf(
    "title" to Sessions.approvalFieldTitle,
    "decision" to Sessions.approvalFieldDecision,
    "decidedAt" to Sessions.approvalFieldDecidedAt,
    "decidedByType" to Sessions.approvalFieldDecidedByType,
    "report" to Sessions.approvalFieldReport,
    "review" to Sessions.approvalFieldReview,
    "answers" to Sessions.approvalFieldAnswers,
    "reason" to Sessions.approvalFieldReason,
    "problems" to Sessions.approvalFieldProblems,
    "resultingSeal" to Sessions.approvalFieldResultingSeal,
    "projectTitle" to Sessions.approvalFieldProjectTitle,
    "listTitle" to Sessions.approvalFieldListTitle,
    "completionCriterion" to Sessions.approvalFieldCompletionCriterion,
    "becomingRunnable" to Sessions.approvalFieldBecomingRunnable,
    "becomingManual" to Sessions.approvalFieldBecomingManual,
    "becomingBlocked" to Sessions.approvalFieldBecomingBlocked,
    "cycle" to Sessions.approvalFieldCycle,
    "kind" to Sessions.approvalFieldKind,
    "subjectTitle" to Sessions.approvalFieldSubjectTitle,
    "requiredAction" to Sessions.approvalFieldRequiredAction,
    "refusal" to Sessions.approvalFieldRefusal,
    "disqualification" to Sessions.approvalFieldDisqualification,
    "filedAt" to Sessions.approvalFieldFiledAt,
    "baselineSeal" to Sessions.approvalFieldBaselineSeal,
    "currentSeal" to Sessions.approvalFieldCurrentSeal,
    "changesSinceConfirmed" to Sessions.approvalFieldChangesSinceConfirmed,
    "criteriaMaterial" to Sessions.approvalFieldCriteriaMaterial,
    "startedWith" to Sessions.approvalFieldStartedWith,
    "detailLine" to Sessions.approvalFieldDetailLine,
    "waitingSince" to Sessions.approvalFieldWaitingSince,
    "blocksTaskIds" to Sessions.approvalFieldBlocksTaskIds,
    "ifUnanswered" to Sessions.approvalFieldIfUnanswered,
    "note" to Sessions.approvalNote,
)

@Composable
internal fun DetailFold(label: String, body: @Composable () -> Unit) {
    val l10n = LocalOrbitL10n.current
    var expanded by remember { mutableStateOf(false) }
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().heightIn(min = 36.dp).clickable(role = Role.Button) { expanded = !expanded }.padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(l10n.t(if (expanded) Sessions.approvalHide else Sessions.approvalShow, mapOf("label" to label)), style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium), color = secondary)
        Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(14.dp).rotate(if (expanded) 180f else 0f).clearAndSetSemantics {}, tint = secondary)
    }
    if (expanded) body()
}

@Composable
internal fun LinkButton(label: String, destination: String, open: (String) -> Unit) {
    TextButton(onClick = { open(destination) }) { Text(label) }
}

@Composable
private fun IntegrationCheckBody(input: JsonObject) {
    val l10n = LocalOrbitL10n.current
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        listOf("landing", "merge").forEach { layer ->
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(if (layer == "landing") l10n.t(Projects.landingCheckLabel) else l10n.t(Sessions.approvalMergeCheck), style = MaterialTheme.typography.titleSmall)
                listOf(false, true).forEach { after ->
                    Text(l10n.t(if (after) Sessions.approvalMergeCheckAfter else Sessions.approvalMergeCheckNow), style = MaterialTheme.typography.labelMedium)
                    CodeText(IntegrationCheckProposal.command(input, layer, after, l10n), "sh")
                    IntegrationCheckProposal.timeout(input, layer, after, l10n)?.let { Text(it, style = MaterialTheme.typography.labelMedium) }
                }
            }
        }
        Text(l10n.t(Projects.landingCheckApplies), style = MaterialTheme.typography.labelMedium)
    }
}
