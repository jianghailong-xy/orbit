package io.orbitd.android.reader

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp

/** Visual height of every floating pill in the session header (leading back circle, center capsule, trailing pill),
 * matching `JumpToLatestDisc` (40 dp) and iOS's uniform nav-bar glass controls. */
internal val SESSION_HEADER_PILL_HEIGHT = 40.dp

/** Overall height of the floating session header row (48 dp touch target around the 40 dp visual pills). */
internal val SESSION_HEADER_BAR_HEIGHT = 48.dp

/** Top clearance the transcript reserves so its first item starts cleanly under the floating pills (4 dp top + 40 dp pill + 6 dp gap). */
internal val SESSION_HEADER_CLEARANCE = 50.dp

/**
 * Floating translucent surface for the session header's pills (iOS 26 Liquid Glass nav-bar buttons and capsules):
 * crisp translucent white with a subtle hairline border and soft lift in light mode, elevated charcoal in dark mode
 * (where the transcript sits on pure black). An optional [borderTint] gives the waiting capsule its amber edge.
 */
@Composable
internal fun Modifier.sessionHeaderPillSurface(
    shape: Shape = CircleShape,
    borderTint: Color? = null,
): Modifier {
    val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
    val fill = if (light) Color.White.copy(alpha = 0.94f) else Color(0xFF1F2024).copy(alpha = 0.92f)
    val borderColor = borderTint ?: if (light) MaterialTheme.colorScheme.onSurface.copy(alpha = 0.10f) else Color.White.copy(alpha = 0.14f)
    val elevation = if (light) 4.dp else 6.dp
    return shadow(
        elevation = elevation,
        shape = shape,
        clip = false,
        ambientColor = Color.Black.copy(alpha = if (light) 0.16f else 0.45f),
        spotColor = Color.Black.copy(alpha = if (light) 0.22f else 0.55f),
    )
        .background(fill, shape)
        .border(BorderStroke(0.5.dp, borderColor), shape)
        .clip(shape)
}

/**
 * Circular floating button in the session header (Back or Navigation menu on the left): a 40 dp pill centered inside
 * a 48 dp touch target so taps register cleanly without inflating the bar height.
 */
@Composable
internal fun SessionHeaderCircleButton(
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    content: @Composable () -> Unit,
) {
    Box(
        modifier = modifier
            .size(SESSION_HEADER_BAR_HEIGHT)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { this.contentDescription = contentDescription },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(SESSION_HEADER_PILL_HEIGHT)
                .sessionHeaderPillSurface(CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface.copy(alpha = if (enabled) 1f else 0.38f)) {
                content()
            }
        }
    }
}

/**
 * Floating iOS-style session navigation bar overlaid on top of the transcript (iOS `ConsoleView` toolbar):
 * - Leading: floating circular Back (or drawer menu) button.
 * - Center: truly centered between leading and trailing (like iOS `.principal`), holding at most one capsule
 *   (Handing over / Waiting / Question), capped at 260 dp and clamped cleanly between the side buttons on narrow phones.
 * - Trailing: unified floating pill holding the session's actions (a solo 40 dp circle for `⋯`, or one shared
 *   capsule `[ ⊞ N  ⋯ ]` when the session belongs to a project, matching iOS 26's grouped trailing bar button).
 */
@Composable
internal fun SessionFloatingHeaderBar(
    leading: @Composable () -> Unit,
    center: @Composable () -> Unit,
    trailing: @Composable RowScope.() -> Unit,
    modifier: Modifier = Modifier,
) {
    // Leading and trailing slots already carry 4 dp horizontal inset around their 40 dp visual pills,
    // so a 4 dp layout gap yields a clean 8 dp visual separation between pills while giving the center
    // capsule enough width to show "1 waiting below" without truncation even on a 360 dp phone.
    val gapPx = with(androidx.compose.ui.platform.LocalDensity.current) { 4.dp.roundToPx() }
    val maxCenterPx = with(androidx.compose.ui.platform.LocalDensity.current) { 260.dp.roundToPx() }
    Layout(
        modifier = modifier
            .fillMaxWidth()
            .height(SESSION_HEADER_BAR_HEIGHT)
            .padding(horizontal = 8.dp),
        content = {
            Box(contentAlignment = Alignment.CenterStart) { leading() }
            Box(contentAlignment = Alignment.Center) { center() }
            Box(Modifier.height(SESSION_HEADER_BAR_HEIGHT).padding(horizontal = 4.dp), contentAlignment = Alignment.CenterEnd) {
                Row(
                    modifier = Modifier
                        .height(SESSION_HEADER_PILL_HEIGHT)
                        .widthIn(min = SESSION_HEADER_PILL_HEIGHT)
                        .sessionHeaderPillSurface(CircleShape),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center,
                ) {
                    CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface) {
                        trailing()
                    }
                }
            }
        },
    ) { measurables, constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val leadingPlaceable = measurables[0].measure(loose)
        val trailingPlaceable = measurables[2].measure(loose)
        val availableCenter = (constraints.maxWidth - leadingPlaceable.width - trailingPlaceable.width - 2 * gapPx).coerceAtLeast(0)
        val centerPlaceable = measurables[1].measure(
            Constraints(minWidth = 0, maxWidth = minOf(availableCenter, maxCenterPx), minHeight = 0, maxHeight = constraints.maxHeight)
        )
        val width = constraints.maxWidth
        val height = constraints.maxHeight
        layout(width, height) {
            leadingPlaceable.placeRelative(0, (height - leadingPlaceable.height) / 2)
            trailingPlaceable.placeRelative(width - trailingPlaceable.width, (height - trailingPlaceable.height) / 2)
            if (centerPlaceable.width > 0) {
                val minX = leadingPlaceable.width + gapPx
                val maxX = (width - trailingPlaceable.width - gapPx - centerPlaceable.width).coerceAtLeast(minX)
                val centeredX = ((width - centerPlaceable.width) / 2).coerceIn(minX, maxX)
                centerPlaceable.placeRelative(centeredX, (height - centerPlaceable.height) / 2)
            }
        }
    }
}
