package io.orbitd.android.reader

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.cards.number
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.cards.objects
import io.orbitd.android.core.cards.text
import io.orbitd.android.projects.ProjectAttention
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import java.time.Instant

/**
 * Copy for the pinned recovery & waiting-items strip above the composer when a project's
 * coordinator is unavailable (`FAILED` with no auto-retry armed, or paused for `COORDINATOR_ENDED`).
 * Matches web `COORDINATOR_WAITING_COPY` (`CoordinatorWaitingStrip.tsx`) verbatim.
 */
internal object CoordinatorWaitingCopy {
    fun failedTitle(count: Int, hasEvidence: Boolean): String {
        if (count <= 0) return "Coordinator failed"
        val noun = if (hasEvidence) (if (count == 1) "item" else "items") else (if (count == 1) "exception" else "exceptions")
        return "$count $noun waiting for this coordinator"
    }

    fun failedHint(count: Int): String = when {
        count <= 0 -> "Resume this coordinator to continue the project, or start a fresh coordinator."
        count == 1 -> "Held until this coordinator runs again — resuming delivers it automatically, or start a fresh coordinator."
        else -> "Held until this coordinator runs again — resuming delivers them automatically, or start a fresh coordinator."
    }

    fun endedTitle(count: Int): String = if (count <= 0) {
        "Project paused — coordinator ended"
    } else {
        "Project paused — coordinator ended · $count ${if (count == 1) "item" else "items"} waiting"
    }

    fun endedHint(count: Int): String = when {
        count <= 0 -> "Resume this coordinator to continue the project, or start a fresh coordinator."
        count == 1 -> "Resume this coordinator to deliver it, or start a fresh coordinator."
        else -> "Resume this coordinator to deliver them, or start a fresh coordinator."
    }

    const val resumeCoordinator = "Resume coordinator"
    const val resumingCoordinator = "Resuming…"
    const val startNewCoordinator = "Start a new coordinator"
    const val startingCoordinator = "Starting…"
    const val replaceConfirmText = "Complete this failed conversation and open a fresh coordinator with the project's state digest?"
    const val replaceConfirmAction = "Complete and start new"
    const val cancel = "Cancel"
    const val show = "Show"
    const val hide = "Hide"
    const val taskLink = "Task ↗"
    fun evidenceTitle(title: String, revision: String): String = "$title (rev $revision)"

    fun kindLabel(kind: String?): String = when (kind) {
        "TASK_FAILED" -> "Task failed"
        "INTEGRATION_CONFLICT" -> "Merge conflict"
        "INTEGRATION_CHECK_FAILED" -> "Check failed"
        "INTEGRATION_ERROR" -> "Landing error"
        "DELIVERY_REVIEW" -> "Delivery review"
        "LANDING_UNOBSERVED" -> "Landing check"
        "EVIDENCE_UNDECIDED", "EVIDENCE" -> "Evidence waiting"
        else -> "Exception"
    }
}

internal enum class CoordinatorWaitingMode { FAILED, ENDED }

internal data class CoordinatorWaitingEntry(
    val key: String,
    val kindLabel: String,
    val title: String,
    val waitingSince: String?,
    val taskId: String?,
    val isEvidence: Boolean,
)

/** Pure rules for when the coordinator waiting strip appears and which items it lists (web `CoordinatorWaitingStrip.tsx`). */
internal object CoordinatorWaitingLogic {
    fun mode(detail: JsonObject?, projectDoc: JsonObject?): CoordinatorWaitingMode? {
        if (detail == null) return null
        val projectId = detail.text("projectId") ?: detail.obj("projectMembership")?.text("projectId") ?: return null
        if (projectId.isBlank() || detail.text("deletedAt") != null) return null
        val role = detail.obj("projectMembership")?.text("role")
        if (role != null && role != "COORDINATOR") return null
        if (detail.obj("coordinatorHandoff")?.text("state") == "COMPLETED") return null
        if (projectDoc?.text("pausedAt") != null && projectDoc.text("pausedReason") == "COORDINATOR_ENDED") {
            return CoordinatorWaitingMode.ENDED
        }
        val failed = (detail["released"] as? JsonPrimitive)?.booleanOrNull == true &&
            detail.text("endReason").isNullOrEmpty() &&
            detail.text("lastTurnOutcome") == "FAILED" &&
            detail.text("retryAt").isNullOrEmpty()
        return if (failed) CoordinatorWaitingMode.FAILED else null
    }

    fun entries(
        openItems: JsonObject?,
        evidenceDecisions: JsonObject?,
        now: Instant = Instant.now(),
    ): List<CoordinatorWaitingEntry> {
        val list = mutableListOf<CoordinatorWaitingEntry>()
        for (row in openItems?.objects("withCoordinator").orEmpty()) {
            val itemId = row.text("itemId") ?: continue
            val kind = row.text("kind")
            list += CoordinatorWaitingEntry(
                key = "item:$itemId",
                kindLabel = CoordinatorWaitingCopy.kindLabel(kind),
                title = row.text("title").orEmpty(),
                waitingSince = row.text("waitingSince"),
                taskId = row.text("taskId"),
                isEvidence = kind == "EVIDENCE_UNDECIDED",
            )
        }
        for (row in evidenceDecisions?.objects("waitingOnCoordinator").orEmpty()) {
            val taskId = row.text("taskId") ?: continue
            val rev = row.text("evidenceRevision") ?: continue
            val since = row.text("submittedAt") ?: row.number("ageSeconds")?.let { age ->
                now.minusSeconds(age.coerceAtLeast(0).toLong()).toString()
            }
            list += CoordinatorWaitingEntry(
                key = "evidence:$taskId:$rev",
                kindLabel = CoordinatorWaitingCopy.kindLabel("EVIDENCE"),
                title = CoordinatorWaitingCopy.evidenceTitle(row.text("title").orEmpty(), rev),
                waitingSince = since,
                taskId = taskId,
                isEvidence = true,
            )
        }
        return list.sortedWith(
            compareBy<CoordinatorWaitingEntry> { entry ->
                entry.waitingSince?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: Long.MAX_VALUE
            }.thenBy { it.key },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CoordinatorWaitingStrip(
    sessionKey: String,
    mode: CoordinatorWaitingMode,
    entries: List<CoordinatorWaitingEntry>,
    onOpenTask: (String) -> Unit,
    onResumeCoordinator: (() -> Unit)? = null,
    resumingCoordinator: Boolean = false,
    onStartNewCoordinator: (() -> Unit)? = null,
    startingCoordinator: Boolean = false,
    /** Whether Start on a failed coordinator asks first: not when it opens the New Session draft, which ends nothing until its Send. */
    confirmReplace: Boolean = true,
    now: Instant = Instant.now(),
    modifier: Modifier = Modifier,
) {
    var expanded by remember(sessionKey, mode) { mutableStateOf(true) }
    var confirmingReplace by remember(sessionKey, mode) { mutableStateOf(false) }
    val semantic = LocalOrbitColors.current
    val isEnded = mode == CoordinatorWaitingMode.ENDED
    val hasEntries = entries.isNotEmpty()
    val busy = resumingCoordinator || startingCoordinator
    val bg = if (isEnded) semantic.needsYou.copy(alpha = .09f) else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = .45f)
    val border = if (isEnded) semantic.needsYou.copy(alpha = .35f) else MaterialTheme.colorScheme.outlineVariant
    val titleColor = if (isEnded) semantic.needsYou else MaterialTheme.colorScheme.onSurface
    val hasEvidence = entries.any { it.isEvidence }
    val title = if (isEnded) {
        CoordinatorWaitingCopy.endedTitle(entries.size)
    } else {
        CoordinatorWaitingCopy.failedTitle(entries.size, hasEvidence)
    }
    val hint = if (isEnded) {
        CoordinatorWaitingCopy.endedHint(entries.size)
    } else {
        CoordinatorWaitingCopy.failedHint(entries.size)
    }

    Surface(
        modifier = modifier.fillMaxWidth().testTag("coordinator-waiting-strip"),
        shape = RoundedCornerShape(10.dp),
        color = bg,
        border = BorderStroke(1.dp, border),
    ) {
        Column(Modifier.fillMaxWidth()) {
            val headModifier = Modifier
                .fillMaxWidth()
                .then(if (hasEntries) Modifier.clickable(role = Role.Button) { expanded = !expanded } else Modifier)
                .padding(horizontal = 11.dp, vertical = 8.dp)
            Row(
                modifier = headModifier,
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    if (isEnded) "⏸" else "!",
                    color = if (isEnded) semantic.needsYou else MaterialTheme.colorScheme.error,
                    fontWeight = FontWeight.Bold,
                    style = MaterialTheme.typography.labelLarge,
                )
                Text(
                    title,
                    Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    color = titleColor,
                    fontWeight = FontWeight.SemiBold,
                    style = MaterialTheme.typography.labelLarge,
                )
                if (hasEntries) {
                    Text(
                        if (expanded) "${CoordinatorWaitingCopy.hide} ▴" else "${CoordinatorWaitingCopy.show} ▾",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.labelSmall,
                    )
                }
            }
            if (!hasEntries || expanded) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(start = 11.dp, end = 11.dp, bottom = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        hint,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodySmall,
                    )
                    if (hasEntries) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(7.dp))
                                .background(MaterialTheme.colorScheme.surface)
                                .padding(horizontal = 8.dp, vertical = 5.dp),
                            verticalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            entries.forEachIndexed { index, entry ->
                                if (index > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = .5f))
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                                ) {
                                    Text(
                                        entry.kindLabel,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(4.dp))
                                            .background(MaterialTheme.colorScheme.surfaceVariant)
                                            .padding(horizontal = 6.dp, vertical = 1.dp),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        fontWeight = FontWeight.SemiBold,
                                        maxLines = 1,
                                    )
                                    Text(
                                        entry.title,
                                        Modifier.weight(1f),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        style = MaterialTheme.typography.bodySmall,
                                        fontWeight = FontWeight.Medium,
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                    ProjectAttention.elapsedLabel(entry.waitingSince, now)?.let { age ->
                                        Text(
                                            age,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    entry.taskId?.let { tid ->
                                        Text(
                                            CoordinatorWaitingCopy.taskLink,
                                            modifier = Modifier.clickable(role = Role.Button) { onOpenTask(tid) },
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.primary,
                                            fontWeight = FontWeight.Medium,
                                        )
                                    }
                                }
                            }
                        }
                    }
                    if (confirmingReplace && !isEnded && onStartNewCoordinator != null) {
                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(7.dp),
                            color = MaterialTheme.colorScheme.surface,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        ) {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 9.dp, vertical = 8.dp),
                                verticalArrangement = Arrangement.spacedBy(7.dp),
                            ) {
                                Text(
                                    CoordinatorWaitingCopy.replaceConfirmText,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Button(
                                        onClick = {
                                            confirmingReplace = false
                                            onStartNewCoordinator()
                                        },
                                        enabled = !busy,
                                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                                        modifier = Modifier.height(32.dp),
                                    ) {
                                        Text(
                                            if (startingCoordinator) CoordinatorWaitingCopy.startingCoordinator else CoordinatorWaitingCopy.replaceConfirmAction,
                                            style = MaterialTheme.typography.labelMedium,
                                        )
                                    }
                                    TextButton(
                                        onClick = { confirmingReplace = false },
                                        enabled = !busy,
                                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                        modifier = Modifier.height(32.dp),
                                    ) {
                                        Text(CoordinatorWaitingCopy.cancel, style = MaterialTheme.typography.labelMedium)
                                    }
                                }
                            }
                        }
                    } else if (onResumeCoordinator != null || onStartNewCoordinator != null) {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            if (onResumeCoordinator != null) {
                                Button(
                                    onClick = onResumeCoordinator,
                                    enabled = !busy,
                                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                                    modifier = Modifier.height(32.dp),
                                ) {
                                    Text(
                                        if (resumingCoordinator) CoordinatorWaitingCopy.resumingCoordinator else CoordinatorWaitingCopy.resumeCoordinator,
                                        style = MaterialTheme.typography.labelMedium,
                                    )
                                }
                            }
                            if (onStartNewCoordinator != null) {
                                OutlinedButton(
                                    onClick = {
                                        if (isEnded || !confirmReplace) onStartNewCoordinator() else confirmingReplace = true
                                    },
                                    enabled = !busy,
                                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                                    modifier = Modifier.height(32.dp),
                                ) {
                                    Text(
                                        if (startingCoordinator) CoordinatorWaitingCopy.startingCoordinator else CoordinatorWaitingCopy.startNewCoordinator,
                                        style = MaterialTheme.typography.labelMedium,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
