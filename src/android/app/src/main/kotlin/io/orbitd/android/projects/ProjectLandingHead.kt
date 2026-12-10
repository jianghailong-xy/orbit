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

/** Live status at the head of a project merge check or merge job. */
@Composable
internal fun ProjectLandingHead(title: String, head: LandingHead, running: Boolean, timedOut: Boolean) {
    val warning = LocalOrbitColors.current.needsYou
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val ink = if (timedOut) warning else if (running) MaterialTheme.colorScheme.primary else muted
    Row(Modifier.fillMaxWidth().testTag("landing-head"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(11.dp)) {
        Box(Modifier.size(30.dp).background(ink.copy(alpha = 0.15f), CircleShape), contentAlignment = Alignment.Center) {
            if (timedOut) Icon(painterResource(R.drawable.ic_warning), null, Modifier.size(16.dp).testTag("landing-head:timed-out"), tint = warning)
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
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** The ring (iOS `LandingRing`): the project page's mark for work in hand, turning while the job runs and standing still while it waits
 * its turn. The system's animator scale stops the turn and nothing else — the state word beside it is what says which half this is. */
@Composable
private fun LandingRing(running: Boolean, size: Dp) {
    val turn = if (running) rememberInfiniteTransition(label = "landing-ring")
        .animateFloat(0f, 360f, infiniteRepeatable(tween(1_600, easing = LinearEasing)), label = "landing-ring").value else 0f
    Icon(painterResource(R.drawable.ic_sync), null, Modifier.size(size).rotate(turn).testTag(if (running) "landing-ring:running" else "landing-ring:still"),
        tint = if (running) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
}
