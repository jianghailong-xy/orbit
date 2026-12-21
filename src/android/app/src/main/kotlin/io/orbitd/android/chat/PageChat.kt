package io.orbitd.android.chat

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.R
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider

// A chat beside a page (board docs/mocks/drive-chat/02-native.html frames 9–12, "Android: the same as iPhone, with Material's parts"):
// the round button and the non-modal sheet, written once and configured by where the chat comes from — Drive today. Inside it the
// session page's own transcript and composer draw the conversation (SessionReader with a [ReaderChat]).

/** What a page's chat says, by where it comes from: the Drive chat's words are DriveChatCopy's. */
data class ChatOrigin(
    val newChat: String,
    val history: String,
    val noHistory: String,
    val placeholder: String,
    val examples: List<String>,
    /** The head's → to the full session page; null where the sheet has none (Drive, board drive-chat 03 ①). */
    val openSession: String?,
    val close: String,
)

/** One card a page's chat draws in the conversation, after the last row of the turn it came from (`turnId`). */
class ReaderChatCard(val key: String, val turnId: String, val content: @Composable () -> Unit)

/**
 * The session reader drawn inside a page's chat sheet: no page bar of its own, the chat's cards placed with their turns ([cards];
 * those whose turn is not among the rows read go under the conversation), the composer's placeholder, and the line under the
 * composer ([scope]: what a message carries).
 */
class ReaderChat(val placeholder: String, val scope: @Composable () -> Unit, val cards: List<ReaderChatCard>)

/**
 * A page chat's reading of the assistant's settled answers: [filter] gives the words as drawn, and [below] draws what stands under an
 * answer (the Scheduled chat's Run now card). Provided around the reader by the page; nothing outside a page chat sets it.
 */
class AssistantExtras(val filter: (String) -> String, val below: @Composable (String) -> Unit)

val LocalAssistantExtras = staticCompositionLocalOf<AssistantExtras?> { null }

/** The sheet's half detent: a little over half the page so the list behind stays scrollable. */
object ChatMetrics {
    const val HALF = 0.56f
}

/**
 * Shared top-bar Chat toggle across Drive, Scheduled, and Wiki
 * (docs/mocks/page-chat-trigger/02-mobile-decisions-board.html).
 *
 * Orthogonal slots:
 * - Icon: `ic_chat` (tinted primary while open) or a 22dp spinner while `working`.
 * - Corner badge: amber `needsYou` count capsule when `needsYouCount > 0`, else green check when `updated && !open`.
 */
@Composable
fun PageChatButton(
    open: Boolean,
    working: Boolean,
    needsYouCount: Int,
    updated: Boolean = false,
    label: String = "Agent",
    onClick: () -> Unit,
    buttonTag: String = "page-chat-button",
    workingTag: String = "page-chat-working",
    countTag: String = "page-chat-count",
    updatedTag: String = "page-chat-updated",
    modifier: Modifier = Modifier,
) {
    val showUpdated = needsYouCount == 0 && updated && !open
    IconButton(
        onClick = onClick,
        modifier = modifier.testTag(buttonTag).semantics { contentDescription = label },
    ) {
        Box {
            if (working) {
                CircularProgressIndicator(
                    Modifier.size(22.dp).testTag(workingTag),
                    strokeWidth = 2.dp,
                )
            } else {
                Icon(
                    painterResource(R.drawable.ic_agent),
                    null,
                    tint = if (open) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                )
            }
            if (needsYouCount > 0) {
                Text(
                    if (needsYouCount > 99) "99+" else "$needsYouCount",
                    Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 8.dp, y = (-6).dp)
                        .background(LocalOrbitColors.current.needsYou, CircleShape)
                        .padding(horizontal = 5.dp, vertical = 1.dp)
                        .testTag(countTag),
                    color = Color.White,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                )
            } else if (showUpdated) {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 6.dp, y = (-4).dp)
                        .size(16.dp)
                        .background(LocalOrbitColors.current.success, CircleShape)
                        .testTag(updatedTag),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(painterResource(R.drawable.ic_check), null, Modifier.size(11.dp), tint = Color.White)
                }
            }
        }
    }
}

/** The sheet's own grey, under the white composer card (board `.sheet`). */
@Composable
fun chatSheetColor(): Color = if (MaterialTheme.colorScheme.surface.luminance() > 0.5f) Color(0xFFF3F4F8) else Color(0xFF1B1C1F)

/**
 * The chat's sheet (board frames 10–12): non-modal — no scrim, so the page behind still scrolls and opens folders, and the scope line follows
 * it — at half or full height, dragged between the two by its handle; the system back closes it. [expanded] is the full detent, for
 * which the page folds its bar away.
 */
@Composable
fun ChatSheet(expanded: Boolean, onExpanded: (Boolean) -> Unit, onClose: () -> Unit, modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit) {
    BackHandler(onBack = onClose)
    BoxWithConstraints(modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
        val full = maxHeight
        val half = maxHeight * ChatMetrics.HALF
        var drag by remember { mutableStateOf(0.dp) }
        val target = (if (expanded) full else half) - drag
        val height by animateDpAsState(target.coerceIn(half * 0.6f, full), label = "chat-sheet")
        val density = LocalDensity.current
        val dragState = rememberDraggableState { delta -> drag += with(density) { delta.toDp() } }
        Column(Modifier.fillMaxWidth().height(if (drag != 0.dp) target.coerceIn(half * 0.6f, full) else height)
            .shadow(12.dp, RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
            .clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)).background(chatSheetColor())
            .imePadding().testTag(if (expanded) "chat-sheet-full" else "chat-sheet-half")) {
            Box(Modifier.fillMaxWidth().height(22.dp).draggable(dragState, Orientation.Vertical, onDragStopped = {
                val moved = drag
                drag = 0.dp
                when {
                    !expanded && moved < -48.dp -> onExpanded(true)
                    expanded && moved > 48.dp -> onExpanded(false)
                    !expanded && moved > 96.dp -> onClose()
                }
            }).clickable(onClickLabel = if (expanded) "Half height" else "Full height") { onExpanded(!expanded) }.testTag("chat-sheet-handle"),
                contentAlignment = Alignment.Center) {
                Box(Modifier.size(32.dp, 4.dp).background(MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f), RoundedCornerShape(2.dp)))
            }
            content()
        }
    }
}

/** One row of the title's history menu: a chat as the list names it. */
data class ChatHistoryRow(val id: String, val title: String, val detail: String?)

/**
 * The sheet's head: the chat's title, which opens a menu of New chat and the history (no separate +, board frame 6 ①), → to the full
 * session page where [ChatOrigin.openSession] names one, and ✕.
 */
@Composable
fun ChatSheetHeader(origin: ChatOrigin, title: String, history: List<ChatHistoryRow>, current: String?, newChat: () -> Unit,
    pick: (String) -> Unit, openSession: (() -> Unit)?, close: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) {
            Row(Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClickLabel = origin.history) { menu = true }.padding(vertical = 6.dp)
                .testTag("chat-title"), verticalAlignment = Alignment.CenterVertically) {
                Text(title, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false))
            }
            OrbitDropdownMenu(menu, { menu = false }, Modifier.widthIn(min = 260.dp).testTag("chat-history")) {
                DropdownMenuItem(text = { Text(origin.newChat) }, onClick = { menu = false; newChat() },
                    leadingIcon = { Icon(painterResource(R.drawable.ic_plus), null) }, modifier = Modifier.testTag("chat-new"))
                OrbitMenuDivider()
                Text(origin.history, Modifier.padding(horizontal = 16.dp, vertical = 8.dp), style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (history.isEmpty()) Text(origin.noHistory, Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                history.forEach { row ->
                    DropdownMenuItem(text = {
                        Column {
                            Text(row.title, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                fontWeight = if (row.id == current) FontWeight.SemiBold else null)
                            row.detail?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        }
                    }, onClick = { menu = false; pick(row.id) }, modifier = Modifier.testTag("chat-history-row"))
                }
            }
        }
        origin.openSession?.let { label ->
            IconButton(onClick = { openSession?.invoke() }, enabled = openSession != null, modifier = Modifier.testTag("chat-open-session")) {
                Icon(painterResource(R.drawable.ic_arrow_forward), label)
            }
        }
        IconButton(onClick = close, Modifier.testTag("chat-close")) { Icon(painterResource(R.drawable.ic_close), origin.close) }
    }
}

/**
 * A new chat's examples (board drive-chat 03 ②): full-width rows stacked over the box, shown while it is empty; each fills the box and
 * sends nothing.
 */
@Composable
fun ChatExamples(origin: ChatOrigin, useExample: (String) -> Unit, modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        origin.examples.forEach { example ->
            Text(example, Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(12.dp))
                .background(MaterialTheme.colorScheme.surface).clickable { useExample(example) }.padding(horizontal = 14.dp, vertical = 10.dp)
                .testTag("chat-example"), fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurface)
        }
    }
}

/** The grey line under a page chat's composer (board drive-chat 03 ② ④): [icon] and what a message carries, in the meta tone. */
@Composable
fun ChatScopeLine(text: String, icon: Int, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        Icon(painterResource(icon), null, Modifier.size(12.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelSmall, maxLines = 1,
            overflow = TextOverflow.Ellipsis)
    }
}

/** A card of the conversation (board `.dcard`): a tinted head with its title and state, the body, and the actions under a divider. */
@Composable
fun ChatCard(title: String, state: String?, tone: ChatCardTone, modifier: Modifier = Modifier, body: @Composable ColumnScope.() -> Unit,
    actions: (@Composable ColumnScope.() -> Unit)? = null) {
    val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    val (head, word) = when (tone) {
        ChatCardTone.DONE -> (if (dark) Color(0xFF173A26) else Color(0xFFE3F3E8)) to LocalOrbitColors.current.success
        ChatCardTone.NEEDS_YOU -> (if (dark) Color(0xFF3D2E12) else Color(0xFFFFF3E0)) to LocalOrbitColors.current.needsYou
        ChatCardTone.QUIET -> MaterialTheme.colorScheme.surfaceVariant to MaterialTheme.colorScheme.onSurfaceVariant
    }
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(MaterialTheme.colorScheme.surface)
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(16.dp))) {
        Row(Modifier.fillMaxWidth().background(head).padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
            state?.let { Text(it, color = word, fontWeight = FontWeight.Medium, fontSize = 14.sp) }
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp), content = body)
        if (actions != null) {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp), content = actions)
        }
    }
}

enum class ChatCardTone { DONE, NEEDS_YOU, QUIET }
