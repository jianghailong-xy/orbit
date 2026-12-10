package io.orbitd.android.projects

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.ui.LocalOrbitColors
/** The head a card wears over a job in flight (iOS `ProjectLandingHead`, owner decision 2026-10-11, board
 * docs/mocks/project-merge-check-row): the timeline's "Merged into main" row one moment earlier — the 30 dp circle carrying the mark,
 * the word, the live clock at the right of it, and one line under both with the state, the wait and the freshness. No chevron: the
 * whole row is the press wherever there is one. */
@Composable
internal fun ProjectLandingHead(title: String, head: LandingHead, running: Boolean, timedOut: Boolean, modifier: Modifier = Modifier,
    detailLines: Int = 1, ok: Boolean = false, failed: Boolean = false) {
    val warning = LocalOrbitColors.current.needsYou
    val success = LocalOrbitColors.current.success
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    // The landing row's ink: the accent while the job runs, grey while it waits its turn or the app cannot read the server, the
    // warning ink a runner the server stopped hearing from wears, the success ink a settled landing that succeeded wears, and the
    // error ink of an attempt that stopped on a failure (board 02 d: the Landings row's red ✕, its word in red).
    val ink = if (ok) success else if (timedOut) warning else if (failed) MaterialTheme.colorScheme.error
        else if (running) MaterialTheme.colorScheme.primary else muted
    Row(modifier.fillMaxWidth().testTag("landing-head"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(11.dp)) {
        Box(Modifier.size(30.dp).background(ink.copy(alpha = 0.15f), CircleShape), contentAlignment = Alignment.Center) {
            if (ok) Icon(painterResource(R.drawable.ic_check), null, Modifier.size(16.dp).testTag("landing-head:done"), tint = success)
            else if (timedOut) Icon(painterResource(R.drawable.ic_warning), null, Modifier.size(16.dp).testTag("landing-head:timed-out"), tint = warning)
            else if (failed) Text("✕", Modifier.testTag("landing-head:failed"), fontWeight = FontWeight.SemiBold, color = ink)
            else LandingRing(running, 15.dp)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(title, Modifier.weight(1f).testTag("landing-head:title"), fontWeight = FontWeight.SemiBold, maxLines = 1,
                    overflow = TextOverflow.Ellipsis, color = if (timedOut) warning else Color.Unspecified)
                // The live number, the one thing on the row that moves: tabular digits so it does not jitter as it counts.
                Text(head.right, Modifier.testTag("landing-head:right"), style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                    fontWeight = FontWeight.SemiBold, color = ink, maxLines = 1, softWrap = false)
            }
            Text(head.detail, Modifier.testTag("landing-head:detail"), style = MaterialTheme.typography.bodyMedium, color = muted,
                maxLines = detailLines, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** The ring (iOS `LandingRing`): the project page's mark for work in hand, turning while the job runs and standing still while it waits
 * its turn. The system's animator scale stops the turn and nothing else — the state word beside it is what says which half this is. */
@Composable
internal fun LandingRing(running: Boolean, size: Dp) {
    val turn = if (running) rememberInfiniteTransition(label = "landing-ring")
        .animateFloat(0f, 360f, infiniteRepeatable(tween(1_600, easing = LinearEasing)), label = "landing-ring").value else 0f
    Icon(painterResource(R.drawable.ic_sync), null, Modifier.size(size).rotate(turn).testTag(if (running) "landing-ring:running" else "landing-ring:still"),
        tint = if (running) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
}
