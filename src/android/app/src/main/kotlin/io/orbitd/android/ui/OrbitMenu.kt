package io.orbitd.android.ui

import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp

/** Shared corner radius for Orbit Android's iOS-matched floating menu cards (26 dp). */
val OrbitMenuShape = RoundedCornerShape(26.dp)

@Composable
private fun isLightMenuSurface(): Boolean = MaterialTheme.colorScheme.surface.luminance() > 0.5f

/** Crisp white in light mode (#FFFFFF, never Material's lavender surfaceContainer), elevated charcoal (#252527) in dark. */
@Composable
fun orbitMenuContainerColor(): Color = if (isLightMenuSurface()) Color.White else Color(0xFF252527)

/** Hairline border around floating menu cards and row context previews. */
@Composable
fun orbitMenuBorder(): BorderStroke {
    val light = isLightMenuSurface()
    return BorderStroke(0.5.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = if (light) 0.08f else 0.14f))
}

/** Soft drop shadow for floating menu cards. */
@Composable
fun orbitMenuShadowElevation(): Dp = if (isLightMenuSurface()) 14.dp else 10.dp

/** Icon tint inside floating menus: muted gray in light mode, onSurfaceVariant in dark, error for destructive actions. */
@Composable
fun orbitMenuIconTint(danger: Boolean = false): Color = when {
    danger -> MaterialTheme.colorScheme.error
    isLightMenuSurface() -> Color(0xFF8A8A8E)
    else -> MaterialTheme.colorScheme.onSurfaceVariant
}

/** Hairline divider tint separating action groups inside floating menus. */
@Composable
fun orbitMenuDividerColor(): Color {
    val light = isLightMenuSurface()
    return MaterialTheme.colorScheme.onSurface.copy(alpha = if (light) 0.10f else 0.14f)
}

/**
 * Orbit's unified floating dropdown menu card: 26 dp rounded corners, crisp white in light mode and
 * elevated charcoal (#252527) in dark, hairline border, soft shadow, and regular 17 sp typography.
 * All app popup menus use this instead of raw Material 3 [DropdownMenu] so menu style stays consistent.
 */
@Composable
fun OrbitDropdownMenu(
    expanded: Boolean,
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    offset: DpOffset = DpOffset(0.dp, 4.dp),
    content: @Composable ColumnScope.() -> Unit,
) {
    val typography = MaterialTheme.typography
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismissRequest,
        modifier = modifier.widthIn(min = 220.dp),
        offset = offset,
        shape = OrbitMenuShape,
        containerColor = orbitMenuContainerColor(),
        tonalElevation = 0.dp,
        shadowElevation = orbitMenuShadowElevation(),
        border = orbitMenuBorder(),
    ) {
        // Legacy DropdownMenuItem rows inside OrbitDropdownMenu inherit regular 17 sp bodyLarge
        // instead of Material's medium-weight labelLarge, matching OrbitMenuItem.
        MaterialTheme(typography = typography.copy(labelLarge = typography.bodyLarge)) {
            Spacer(Modifier.height(2.dp))
            content()
            Spacer(Modifier.height(2.dp))
        }
    }
}

/**
 * One action row inside an Orbit floating menu ([OrbitDropdownMenu] or long-press context menu):
 * optional 19 dp leading icon (or blank [leadingSlot] to keep labels aligned beside checked/icon rows),
 * regular 17 sp label, optional muted subtitle ([note]), optional trailing glyph, red when [danger].
 */
@Composable
fun OrbitMenuItem(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    @DrawableRes icon: Int? = null,
    leadingSlot: Boolean = icon != null,
    trailing: (@Composable () -> Unit)? = null,
    note: String? = null,
    enabled: Boolean = true,
    danger: Boolean = false,
    selected: Boolean? = null,
    iconTint: Color? = null,
    horizontalPadding: Dp = 20.dp,
    iconGap: Dp = 14.dp,
) {
    val alpha = if (enabled) 1f else 0.38f
    val labelColor = (if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface).copy(alpha = alpha)
    val resolvedIconTint = (iconTint ?: orbitMenuIconTint(danger)).copy(alpha = alpha)
    val rowModifier = if (selected != null) modifier.semantics { this.selected = selected } else modifier
    Row(
        modifier = rowModifier
            .fillMaxWidth()
            .heightIn(min = 43.dp)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = horizontalPadding, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(iconGap),
    ) {
        if (icon != null) {
            Icon(painterResource(icon), contentDescription = null, modifier = Modifier.size(19.dp), tint = resolvedIconTint)
        } else if (leadingSlot) {
            Spacer(Modifier.size(19.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.bodyLarge, color = labelColor, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (note != null) Text(
                note,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = if (enabled) 0.8f else 0.38f),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        trailing?.invoke()
    }
}

/** Subtle inset hairline separating action groups inside an Orbit floating menu. */
@Composable
fun OrbitMenuDivider(horizontalPadding: Dp = 20.dp, verticalPadding: Dp = 6.dp) {
    HorizontalDivider(
        modifier = Modifier.padding(horizontal = horizontalPadding, vertical = verticalPadding),
        thickness = 0.75.dp,
        color = orbitMenuDividerColor(),
    )
}
