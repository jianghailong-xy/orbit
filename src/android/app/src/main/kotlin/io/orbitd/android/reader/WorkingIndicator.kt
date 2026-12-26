package io.orbitd.android.reader

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.StartOffset
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n

/**
 * Pure gating rule for the tail working indicator (`WorkingIndicator`), matching iOS `ConsoleModel.showWorkingIndicator`
 * and `TranscriptRows.build` `.working`.
 */
internal object WorkingIndicatorLogic {
    /**
     * Shown from the moment a message is accepted until the agent starts streaming thinking/text or running a tool,
     * an approval asks for the reader, or the turn ends. Never shown under an unsent (`Sending…` / `Not sent`) bubble,
     * a message still held for translation, or a session held by a region/runner/capacity/clone/disk gate.
     */
    fun shouldShow(
        atTail: Boolean,
        denied: Boolean,
        regionHeld: Boolean,
        queuedHeld: Boolean,
        pendingApprovals: Boolean,
        hasPendingSend: Boolean,
        hasHeldTranslation: Boolean,
        sessionRunning: Boolean,
        hasSentBubble: Boolean,
        hasAcceptedHead: Boolean,
        hasStreamingDraft: Boolean,
        lastRowRunningTool: Boolean,
    ): Boolean {
        if (!atTail || denied || regionHeld || queuedHeld || pendingApprovals || hasPendingSend || hasHeldTranslation) return false
        if (!sessionRunning && !hasSentBubble && !hasAcceptedHead) return false
        if (hasStreamingDraft) return false
        if (!hasSentBubble && !hasAcceptedHead && lastRowRunningTool) return false
        return true
    }

    /** Whether [row] is a tool call (or steps group containing one) that has not received its result yet. */
    fun isRunningToolRow(row: TranscriptRow?): Boolean {
        if (row == null) return false
        if (row.steps.isNotEmpty()) return row.steps.any { it.event.type == "tool_use" && it.result == null }
        return row.event.type == "tool_use" && row.result == null
    }
}

/** Three pulsing 5 dp dots, matching iOS `TypingDots` (MessageBubbles.swift). */
@Composable
internal fun TypingDots(modifier: Modifier = Modifier) {
    val transition = rememberInfiniteTransition(label = "typing-dots")
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
        for (i in 0 until 3) {
            val alpha by transition.animateFloat(
                initialValue = 0.3f,
                targetValue = 1f,
                animationSpec = infiniteRepeatable(
                    animation = tween(durationMillis = 600, easing = FastOutSlowInEasing),
                    repeatMode = RepeatMode.Reverse,
                    initialStartOffset = StartOffset(i * 200),
                ),
                label = "dot-$i",
            )
            Box(Modifier.size(5.dp).graphicsLayer { this.alpha = alpha }.background(color, CircleShape))
        }
    }
}

/** Tail working indicator at the assistant gutter, matching iOS `WorkingIndicatorView`. */
@Composable
internal fun WorkingIndicator() {
    val l10n = LocalOrbitL10n.current
    Box(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp)
            .semantics(mergeDescendants = true) { contentDescription = l10n.t(Sessions.transcriptAgentWorking) }
            .testTag("working-indicator"),
    ) {
        TypingDots()
    }
}
