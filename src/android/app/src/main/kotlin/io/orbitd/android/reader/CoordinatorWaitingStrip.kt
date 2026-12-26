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
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.projects.ProjectAttention
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import java.time.Instant

/**
 * Copy for the pinned recovery & waiting-items strip above the composer when a project's
 * coordinator is unavailable (`FAILED` with no auto-retry armed, or paused for `COORDINATOR_ENDED`).
 * The web's words (`CoordinatorWaitingStrip.tsx`), from the same catalog keys.
 */
internal class CoordinatorWaitingCopy(private val l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)) {
    private fun counted(key: String, count: Int) = l10n.t(key, mapOf("count" to count))

    fun failedTitle(count: Int, hasEvidence: Boolean): String = if (count <= 0) l10n.t(Sessions.projectCoordinatorFailed)
        else counted(if (hasEvidence) Projects.coordWaitItems else Projects.coordWaitExceptions, count)
    fun failedHint(count: Int): String =
        if (count <= 0) l10n.t(Projects.coordWaitResumeHint) else counted(Projects.coordWaitHeldHint, count)
    fun endedTitle(count: Int): String =
        if (count <= 0) l10n.t(Projects.coordWaitPaused) else counted(Projects.coordWaitPausedItems, count)
    fun endedHint(count: Int): String =
        if (count <= 0) l10n.t(Projects.coordWaitResumeHint) else counted(Projects.coordWaitDeliverHint, count)

    val resumeCoordinator get() = l10n.t(Projects.coordWaitResume)
    val resumingCoordinator get() = l10n.t(Sessions.consoleMergeResuming)
    val startNewCoordinator get() = l10n.t(Sessions.composerNewCoordinator)
    val startingCoordinator get() = l10n.t(Projects.projectChangeStarting)
    val replaceConfirmText get() = l10n.t(Projects.coordWaitReplaceConfirm)
    val replaceConfirmAction get() = l10n.t(Projects.coordWaitReplaceGo)
    val cancel get() = l10n.t(Common.cancel)
    val show get() = l10n.t(Projects.landingReviewShow)
    val hide get() = l10n.t(Projects.landingReviewHide)
    val taskLink get() = l10n.t(Projects.coordWaitTask)
    fun evidenceTitle(title: String, revision: String): String =
        l10n.t(Projects.coordWaitEvidenceTitle, mapOf("title" to title, "revision" to revision))

    fun kindLabel(kind: String?): String = l10n.t(when (kind) {
        "TASK_FAILED" -> Projects.projectItemTaskFailed
        "INTEGRATION_CONFLICT" -> Projects.projectBlockerMergeConflict
        "INTEGRATION_CHECK_FAILED" -> Projects.landingFixCheckFailed
        "INTEGRATION_ERROR" -> Projects.landingTaskError
        "DELIVERY_REVIEW" -> Projects.projectKindDeliveryReview
        "LANDING_UNOBSERVED" -> Projects.landingCheckLabel
        "EVIDENCE_UNDECIDED", "EVIDENCE" -> Projects.coordWaitEvidence
        else -> Projects.coordWaitException
    })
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
        l10n: OrbitL10n = OrbitL10n(UiLanguage.EN),
    ): List<CoordinatorWaitingEntry> {
        val copy = CoordinatorWaitingCopy(l10n)
        val list = mutableListOf<CoordinatorWaitingEntry>()
        for (row in openItems?.objects("withCoordinator").orEmpty()) {
            val itemId = row.text("itemId") ?: continue
            val kind = row.text("kind")
            list += CoordinatorWaitingEntry(
                key = "item:$itemId",
                kindLabel = copy.kindLabel(kind),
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
                kindLabel = copy.kindLabel("EVIDENCE"),
                title = copy.evidenceTitle(row.text("title").orEmpty(), rev),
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
    val l10n = LocalOrbitL10n.current
    val copy = remember(l10n) { CoordinatorWaitingCopy(l10n) }
    val isEnded = mode == CoordinatorWaitingMode.ENDED
    val hasEntries = entries.isNotEmpty()
    val busy = resumingCoordinator || startingCoordinator
    val bg = if (isEnded) semantic.needsYou.copy(alpha = .09f) else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = .45f)
    val border = if (isEnded) semantic.needsYou.copy(alpha = .35f) else MaterialTheme.colorScheme.outlineVariant
    val titleColor = if (isEnded) semantic.needsYou else MaterialTheme.colorScheme.onSurface
    val hasEvidence = entries.any { it.isEvidence }
    val title = if (isEnded) {
        copy.endedTitle(entries.size)
    } else {
        copy.failedTitle(entries.size, hasEvidence)
    }
    val hint = if (isEnded) {
        copy.endedHint(entries.size)
    } else {
        copy.failedHint(entries.size)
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
                        if (expanded) "${copy.hide} ▴" else "${copy.show} ▾",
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
                                    ProjectAttention.elapsedLabel(entry.waitingSince, now, l10n)?.let { age ->
                                        Text(
                                            age,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    entry.taskId?.let { tid ->
                                        Text(
                                            copy.taskLink,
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
                                    copy.replaceConfirmText,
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
                                            if (startingCoordinator) copy.startingCoordinator else copy.replaceConfirmAction,
                                            style = MaterialTheme.typography.labelMedium,
                                        )
                                    }
                                    TextButton(
                                        onClick = { confirmingReplace = false },
                                        enabled = !busy,
                                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                        modifier = Modifier.height(32.dp),
                                    ) {
                                        Text(copy.cancel, style = MaterialTheme.typography.labelMedium)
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
                                        if (resumingCoordinator) copy.resumingCoordinator else copy.resumeCoordinator,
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
                                        if (startingCoordinator) copy.startingCoordinator else copy.startNewCoordinator,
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
