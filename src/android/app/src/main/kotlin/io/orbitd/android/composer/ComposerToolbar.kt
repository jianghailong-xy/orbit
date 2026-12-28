package io.orbitd.android.composer

import android.graphics.Bitmap
import android.media.MediaDataSource
import android.media.MediaMetadataRetriever
import androidx.annotation.DrawableRes
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider
import io.orbitd.android.ui.OrbitMenuItem
import io.orbitd.android.ui.OrbitMenuShape
import io.orbitd.android.attachments.decodeAttachmentImage
import io.orbitd.android.core.cards.ModeCapsule
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.Ink
import io.orbitd.android.management.UsageRow
import io.orbitd.android.reader.FileKind
import io.orbitd.android.reader.FileKindIcon
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/*
 * The composer card's pieces (board docs/mocks/android-composer-parity, iOS ComposerView's card and toolbar): the card's surface,
 * the staged attachments inside it, and the toolbar at its foot — `+` and the permission mode on the left, the model, the usage
 * gauge, Optimize and a round Send/Stop on the right.
 */

/** The card's corner: the toolbar's round ends sit on its centre, as iOS's `cardRadius`. */
internal val ComposerCardShape = RoundedCornerShape(24.dp)

/** The card's fill: in light #FBFBFB, a hair off the white page as iOS's card reads, and in dark the near-black #1A1A1A iOS 26's glass card reads as over its black page. */
@Composable
internal fun composerCardColor(): Color = MaterialTheme.colorScheme.let { if (it.surface.luminance() > 0.5f) Color(0xFFFBFBFB) else Color(0xFF1A1A1A) }

/** The card's lift in light (iOS 26's glass card over a white page: a soft shadow round it, measured on an iPhone 17 Pro); none in
 *  dark, where iOS shows none on black. */
@Composable
internal fun Modifier.composerCardLift(): Modifier =
    if (MaterialTheme.colorScheme.surface.luminance() > 0.5f) glow(Color.Black.copy(alpha = 0.05f), blur = 20.dp, dy = 2.dp, corner = 24.dp) else this

/** The card's hairline, deeper while the box is being typed in (iOS: 0.22 focused, 0.10 at rest). */
@Composable
internal fun composerCardBorder(focused: Boolean): Color = MaterialTheme.colorScheme.onSurface.copy(alpha = if (focused) 0.24f else 0.12f)

/** The toolbar's words: list-subtitle size, as iOS's `.orbitListSubtitle`. */
@Composable
internal fun toolbarTextStyle(): TextStyle = MaterialTheme.typography.bodyMedium

// Widths of the toolbar's fixed parts, in dp: what the fit below adds up.
internal const val TOOLBAR_PLUS = 40f
internal const val TOOLBAR_SEND = 44f
internal const val TOOLBAR_RING = 32f
internal const val TOOLBAR_CAPSULE = 60f
internal const val TOOLBAR_TEXT_PAD = 12f
/** The mode menu's width (board `.a-menu`). */
internal const val MODE_MENU_WIDTH = 280f
internal const val TOOLBAR_EDGE = 8f
internal const val OPTIMIZE_COMPACT = 40f

/** What the toolbar draws when the row is full: the Optimize button's ✦-only form, and the chip without its effort. */
internal data class ToolbarFit(val compactOptimize: Boolean, val showsEffort: Boolean)

/**
 * What gives way in a full toolbar (board composer-usage-tap 04, option C, as iOS lays it out): the model chip — with its effort —
 * gets its room before Optimize, so "✦ Optimize" folds to ✦ first; the effort leaves the chip next (it stays in the model menu); only
 * then does the model's name truncate. [room] is what the row has for the chip and Optimize together; [optimize] is null with no
 * Optimize on the row.
 */
internal fun toolbarFit(room: Float, chipWithEffort: Float, optimize: Float?): ToolbarFit = when {
    optimize == null -> ToolbarFit(compactOptimize = false, showsEffort = chipWithEffort <= room)
    chipWithEffort + optimize <= room -> ToolbarFit(compactOptimize = false, showsEffort = true)
    chipWithEffort + OPTIMIZE_COMPACT <= room -> ToolbarFit(compactOptimize = true, showsEffort = true)
    else -> ToolbarFit(compactOptimize = true, showsEffort = false)
}

/** Measures the toolbar's words for [toolbarFit]: a string's width in dp, in the style it is drawn in. */
@Composable
internal fun rememberToolbarMeasure(): (String, TextStyle) -> Float {
    val measurer = rememberTextMeasurer()
    val density = androidx.compose.ui.platform.LocalDensity.current
    return remember(measurer, density) {
        { text: String, style: TextStyle -> with(density) { measurer.measure(text, style, maxLines = 1).size.width.toDp().value } }
    }
}

/** The `+` at the toolbar's left end: a 40 dp cell whose target reaches 48 dp into the room beside it. [description] is what it is
 * called aloud: the guest's holds images only. */
@Composable
internal fun ToolbarPlus(enabled: Boolean, description: String = LocalOrbitL10n.current.t(Sessions.composerAddHelp), open: () -> Unit) {
    val add = LocalOrbitL10n.current.t(Sessions.composerAdd)
    Box(Modifier.size(width = TOOLBAR_PLUS.dp, height = 48.dp).clip(CircleShape)
        .clickable(enabled = enabled, role = Role.Button, onClickLabel = add, onClick = open)
        .semantics { contentDescription = description }.testTag("composer-plus"),
        contentAlignment = Alignment.Center) {
        Icon(painterResource(R.drawable.ic_plus), null, Modifier.size(24.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = if (enabled) 1f else 0.38f))
    }
}

/** The `+` menu's corner radius, shared with [OrbitDropdownMenu]. */
internal val ComposerAddMenuShape = OrbitMenuShape

/**
 * The `+` menu, shaped and spaced as iOS draws it (docs/mocks/composer-attach-menu-phone.html):
 * delegates its floating card styling to [OrbitDropdownMenu].
 */
@Composable
internal fun ComposerAddMenu(expanded: Boolean, onDismissRequest: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    OrbitDropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismissRequest,
        modifier = Modifier.widthIn(min = 250.dp).testTag("composer-plus-menu"),
        offset = DpOffset(0.dp, (-6).dp),
        content = content,
    )
}

/** One action row of [ComposerAddMenu]: 19 dp muted leading icon, 16 dp gap, 17 sp regular label (iOS 42.4 pt row). */
@Composable
internal fun ComposerAddMenuItem(label: String, @DrawableRes icon: Int, enabled: Boolean = true,
    modifier: Modifier = Modifier, onClick: () -> Unit) {
    OrbitMenuItem(
        label = label,
        icon = icon,
        enabled = enabled,
        modifier = modifier,
        horizontalPadding = 24.dp,
        iconGap = 16.dp,
        onClick = onClick,
    )
}

/** The inset hairline separating groups in [ComposerAddMenu] (iOS: 24 dp inset on each side). */
@Composable
internal fun ComposerAddMenuDivider() {
    OrbitMenuDivider(horizontalPadding = 24.dp, verticalPadding = 8.dp)
}

/** The width the mode's mark takes before its name, with the space after it: [ToolbarMode]'s spinner or dot. */
internal fun modeMarkWidth(gap: ModeCapsule.Gap?): Float = when (gap) {
    ModeCapsule.Gap.CORRECTING -> 12f + 5f
    ModeCapsule.Gap.STANDING -> 6f + 5f
    null -> 0f
}

/** The permission mode on the toolbar (iOS `modeCapsuleLabel` / `menuLabel`): the mode the session runs in, by its name, which
 * never truncates — borderless with no chevron, medium weight, muted grey at rest, amber beside a spinner while the runner switches
 * Claude back ("Default → Auto") or beside an amber dot while a gap stands, and a subtle rounded highlight only while its menu is
 * [open]. Said aloud with why. Pressed, the modes this engine offers. */
@Composable
internal fun ToolbarMode(capsule: ModeCapsule, enabled: Boolean, open: Boolean = false, onOpen: () -> Unit) {
    val amber = permissionModeGapAmber()
    val gap = capsule.gap != null
    val alpha = if (enabled) 1f else 0.38f
    val ink = (if (gap) amber else MaterialTheme.colorScheme.onSurfaceVariant).copy(alpha = alpha)
    val fill = if (open) MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f) else Color.Transparent
    val shape = RoundedCornerShape(8.dp)
    val words = composerWords()
    val spoken = words.l10n.t(Sessions.pickerModeSpoken, mapOf("mode" to words.spoken(capsule))) + (capsule.head?.let { ". ${words.head(it).sentence}" } ?: "")
    Box(Modifier.height(48.dp).clip(RoundedCornerShape(12.dp)).clickable(enabled = enabled, role = Role.Button, onClick = onOpen)
        .semantics { contentDescription = spoken }
        .testTag("composer-mode"), contentAlignment = Alignment.Center) {
        Row(Modifier.clip(shape).background(fill).testTag("composer-mode-pill")
            .padding(horizontal = 6.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            when (capsule.gap) {
                // On a faint track: at this size the turning arc alone, caught short, reads as a comma.
                ModeCapsule.Gap.CORRECTING -> CircularProgressIndicator(Modifier.size(12.dp).testTag("composer-mode-correcting"),
                    color = ink, strokeWidth = 1.5.dp, trackColor = ink.copy(alpha = 0.25f))
                ModeCapsule.Gap.STANDING -> Box(Modifier.size(6.dp).clip(CircleShape).background(ink).testTag("composer-mode-gap"))
                null -> Unit
            }
            Text(words.label(capsule), style = toolbarTextStyle(), fontWeight = FontWeight.Medium, maxLines = 1, softWrap = false, color = ink)
        }
    }
}

/** One mode in the toolbar's menu: ✓ on the one in use, its row tinted, and what the mode does there where the engine says ([note]). */
@Composable
internal fun ModeMenuItem(label: String, selected: Boolean, note: String?, enabled: Boolean, modifier: Modifier = Modifier, pick: () -> Unit) {
    DropdownMenuItem(text = {
        Column {
            Text(label)
            note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }, leadingIcon = { Box(Modifier.width(20.dp)) { if (selected) Text("✓", color = MaterialTheme.colorScheme.primary) } },
        enabled = enabled, onClick = pick,
        // The ticked row is tinted (board `.a-menu .it.sel`).
        modifier = (if (selected) Modifier.background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)) else Modifier)
            .then(modifier).semantics { this.selected = selected })
}

/**
 * Send, or Stop with nothing typed where there is something to stop: a 40 dp filled circle in a 44 dp cell, its target 48 dp (iOS's
 * 32 pt `sendControls`, at Material's size). Greyed with nothing to send; a spinner while the message waits for its uploads or goes.
 * Said aloud by [label] ("Send", "Stop", "Uploading…", "Sending…").
 */
@Composable
internal fun RoundSend(stop: Boolean, waiting: Boolean, enabled: Boolean, label: String, modifier: Modifier, press: () -> Unit) {
    Box(Modifier.width(TOOLBAR_SEND.dp), contentAlignment = Alignment.Center) {
        FilledIconButton(onClick = press, enabled = enabled, modifier = modifier.size(40.dp).semantics { contentDescription = label }) {
            if (waiting) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = LocalContentColor.current)
            else Icon(painterResource(if (stop) R.drawable.ic_stop else R.drawable.ic_arrow_up), null, Modifier.size(22.dp))
        }
    }
}

/** The context window's ring (iOS `UsageRing`): the share used, from the top, in the accent until 75%, amber from there and red from
 * 90%; a solid empty ring while no reading has come yet, a dashed one where the engine never reports one. */
@Composable
internal fun UsageRingIcon(percent: Int, unavailable: Boolean, size: Dp = 16.dp) {
    val track = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.18f)
    val ink = when {
        percent >= 90 -> MaterialTheme.colorScheme.error
        percent >= 75 -> io.orbitd.android.ui.LocalOrbitColors.current.needsYou
        else -> MaterialTheme.colorScheme.primary
    }
    val dashed = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f)
    Canvas(Modifier.size(size).padding(1.25.dp)) {
        val width = (if (unavailable) 1.5.dp else 2.5.dp).toPx()
        val inset = width / 2
        val arc = androidx.compose.ui.geometry.Size(this.size.width - width, this.size.height - width)
        val topLeft = androidx.compose.ui.geometry.Offset(inset, inset)
        if (unavailable) {
            drawArc(dashed, 0f, 360f, false, topLeft, arc, style = Stroke(width, pathEffect = PathEffect.dashPathEffect(floatArrayOf(2.2.dp.toPx(), 2.2.dp.toPx()))))
            return@Canvas
        }
        drawArc(track, 0f, 360f, false, topLeft, arc, style = Stroke(width))
        if (percent > 0) drawArc(ink, -90f, 360f * percent.coerceIn(0, 100) / 100f, false, topLeft, arc, style = Stroke(width, cap = StrokeCap.Round))
    }
}

/** A plan window as the gauge's capsule draws it (iOS `UsageBar`): 24 × 5 dp, in the accent; amber near its limit — from 90% used,
 * or, for a reading of what is left, where the row says so — and red once spent. */
@Composable
internal fun UsageBarIcon(row: UsageRow) {
    val track = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.18f)
    val ink = when {
        row.spent -> MaterialTheme.colorScheme.error
        (if (row.remaining) row.nearLimit else row.percent >= 90) -> io.orbitd.android.ui.LocalOrbitColors.current.needsYou
        else -> MaterialTheme.colorScheme.primary
    }
    Box(Modifier.size(width = 24.dp, height = 5.dp).clip(RoundedCornerShape(3.dp)).background(track)) {
        Box(Modifier.fillMaxHeight().fillMaxWidth(row.gaugeFraction.coerceIn(0f, 1f)).clip(RoundedCornerShape(3.dp)).background(ink))
    }
}

/**
 * The staged attachments, inside the card above the text, as iOS's `ComposerAttachmentsView` draws them
 * (docs/mocks/composer-attachment-consistency, option A): an image, or a video by its first frame, as a 48 dp thumbnail; any other
 * file as a card as tall, with the icon a sent file has. Each has its × out on the corner. They wrap onto new rows, and scroll past
 * the third so the text keeps its room. One whose upload failed is not here: the model drops it and says why in the error line above
 * the card.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AttachmentStrip(attachments: List<StagedAttachment>, uploads: Map<String, Float>,
    bytes: suspend (String) -> ByteArray, open: (StagedAttachment) -> Unit, remove: (StagedAttachment) -> Unit) {
    if (attachments.isEmpty()) return
    // The padding is inside the scroller, so an × that sits out past its corner is not cut off by the strip's edge.
    FlowRow(Modifier.fillMaxWidth().heightIn(max = 172.dp).verticalScroll(rememberScrollState()).padding(start = 12.dp, end = 12.dp, top = 12.dp)
        .testTag("composer-attachments"), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        attachments.forEach { att ->
            key(att.id) {
                val uploading = att.id in uploads
                val video = att.mime.startsWith("video/")
                val thumb = if (video || att.mime.startsWith("image/")) attachmentThumb(att, bytes) else null
                // A video whose frame can't be read (or hasn't been yet) is a file like any other.
                if (att.mime.startsWith("image/") || thumb != null) ThumbChip(att, thumb, video, uploading, open, remove)
                else FileCard(att, uploading, open, remove)
            }
        }
    }
}

/** An image, or a video's first frame, small enough for its chip; null until it is read, or when it can't be. */
@Composable
private fun attachmentThumb(att: StagedAttachment, bytes: suspend (String) -> ByteArray): Bitmap? {
    val bitmap by produceState<Bitmap?>(null, att.id, att.size) {
        if (att.size <= 0) return@produceState
        value = try {
            val data = bytes(att.id)
            withContext(Dispatchers.Default) {
                if (att.mime.startsWith("video/")) videoFrame(data) else decodeAttachmentImage({ data.inputStream() }, maxDimension = 192)
            }
        } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
    }
    return bitmap
}

private fun videoFrame(data: ByteArray): Bitmap? {
    val retriever = MediaMetadataRetriever()
    return try {
        retriever.setDataSource(object : MediaDataSource() {
            override fun getSize() = data.size.toLong()
            override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
                if (position >= data.size) return -1
                val count = minOf(size, data.size - position.toInt())
                data.copyInto(buffer, offset, position.toInt(), position.toInt() + count)
                return count
            }
            override fun close() = Unit
        })
        retriever.getScaledFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 192, 192)
    } finally { retriever.release() }
}

@Composable
private fun ThumbChip(att: StagedAttachment, bitmap: Bitmap?, video: Boolean, uploading: Boolean,
    open: (StagedAttachment) -> Unit, remove: (StagedAttachment) -> Unit) {
    val shape = RoundedCornerShape(8.dp)
    Box(Modifier.size(48.dp)) {
        Box(Modifier.fillMaxSize().clip(shape).background(MaterialTheme.colorScheme.surfaceVariant)
            .border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f), shape)
            .clickable(enabled = att.size > 0, role = Role.Button, onClick = { open(att) })
            .semantics { contentDescription = attachmentLabel(att) }.testTag("composer-attachment:${att.id}"), contentAlignment = Alignment.Center) {
            bitmap?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
            if (uploading) {
                Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.35f)))
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Color.White)
            } else if (video) {
                Box(Modifier.size(21.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.45f)), contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.ic_play), null, Modifier.size(11.dp), tint = Color.White)
                }
            }
        }
        RemoveBadge(att, remove)
    }
}

/** iOS's 30 pt target round a small ✕ badge, nudged up and out so it reaches past the chip rather than over it. */
@Composable
private fun BoxScope.RemoveBadge(att: StagedAttachment, remove: (StagedAttachment) -> Unit) {
    val removeLabel = LocalOrbitL10n.current.t(Sessions.composerRemoveNamed, mapOf("name" to att.name))
    Box(Modifier.align(Alignment.TopEnd).offset(x = 8.dp, y = (-8).dp).size(30.dp).clip(CircleShape)
        .clickable(role = Role.Button, onClick = { remove(att) }).semantics { contentDescription = removeLabel }
        .testTag("composer-attachment-remove:${att.id}"), contentAlignment = Alignment.Center) {
        Box(Modifier.size(16.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)).clearAndSetSemantics {},
            contentAlignment = Alignment.Center) {
            Icon(painterResource(R.drawable.ic_close), null, Modifier.size(9.dp), tint = Color.White)
        }
    }
}

@Composable
private fun FileCard(att: StagedAttachment, uploading: Boolean, open: (StagedAttachment) -> Unit, remove: (StagedAttachment) -> Unit) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val l10n = LocalOrbitL10n.current
    val kind = FileKind.of(att.name, att.mime)
    val shape = RoundedCornerShape(8.dp)
    // The dark surface is black, darker than the box: a step lighter than the box instead, so the × shows.
    val scheme = MaterialTheme.colorScheme
    val fill = if (scheme.surface.luminance() < 0.5f) scheme.onSurface.copy(alpha = 0.08f) else scheme.surface
    Box {
        Row(Modifier.widthIn(max = 200.dp).height(48.dp).clip(shape).background(fill)
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
            .clickable(enabled = att.size > 0, role = Role.Button, onClick = { open(att) })
            .semantics { contentDescription = attachmentLabel(att) }.testTag("composer-attachment:${att.id}")
            .padding(start = 8.dp, end = 24.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            FileKindIcon(kind, scale = 0.8f)
            Column(Modifier.weight(1f, fill = false)) {
                Text(att.name, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    if (uploading) CircularProgressIndicator(Modifier.size(10.dp), strokeWidth = 1.5.dp, color = secondary)
                    Text(if (uploading) l10n.t(Sessions.composerUploading) else if (att.size > 0) fileSize(att.size.toLong(), l10n) else kind.kind,
                        style = MaterialTheme.typography.labelMedium, color = secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        RemoveBadge(att, remove)
    }
}

/** What an attachment is called aloud, and what the composer's tests find it by: its name and size, as the old rows read. */
private fun attachmentLabel(att: StagedAttachment) = "${att.name} · ${att.size / 1024} KB"

/** A file's size as iOS's ByteCountFormatter writes it in the file count style: decimal units, "212 KB", "1.5 MB". */
internal fun fileSize(bytes: Long, l10n: OrbitL10n = ENGLISH): String = when {
    bytes <= 0 -> l10n.t(Sessions.composerSizeZero)
    bytes < 1_000 -> l10n.t(Sessions.composerSizeBytes, mapOf("count" to bytes))
    bytes < 1_000_000 -> "${Math.round(bytes / 1_000.0)} KB"
    bytes < 1_000_000_000 -> String.format(java.util.Locale.US, "%.1f MB", bytes / 1_000_000.0)
    else -> String.format(java.util.Locale.US, "%.2f GB", bytes / 1_000_000_000.0)
}
