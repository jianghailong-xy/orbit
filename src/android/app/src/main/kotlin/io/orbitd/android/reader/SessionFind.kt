package io.orbitd.android.reader

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.EventSearchHit
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.text.FindHighlightAllBg
import io.orbitd.android.text.SessionFindLogic
import io.orbitd.android.watch.WatchTime
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/** State holder for in-session find on Android (mirroring iOS `SessionFindState`, Option A:
 * full search & match list collapsing into a compact floating top pill bar while reading). */
@Stable
internal class SessionFindState {
    var isOpen by mutableStateOf(false)
    var isListVisible by mutableStateOf(true)
    var query by mutableStateOf("")
    var shownQuery by mutableStateOf("")
    var hits by mutableStateOf<List<EventSearchHit>>(emptyList())
    var total by mutableStateOf(0)
    var totalCapped by mutableStateOf(false)
    var cursor by mutableStateOf<Int?>(null)
    var isSearching by mutableStateOf(false)
    var isJumping by mutableStateOf(false)
    var errorMessage by mutableStateOf<String?>(null)
    var currentSeq by mutableStateOf<Long?>(null)
    var focusTick by mutableStateOf(0)

    val activeHighlightQuery: String?
        get() = if (isOpen) shownQuery.trim().takeIf { it.isNotEmpty() } else null

    fun open() {
        isOpen = true
        isListVisible = true
        focusTick++
    }

    fun reopenList() {
        if (!isOpen) return
        isListVisible = true
        focusTick++
    }

    fun close() {
        isOpen = false
        isListVisible = true
        query = ""
        shownQuery = ""
        hits = emptyList()
        total = 0
        totalCapped = false
        cursor = null
        isSearching = false
        isJumping = false
        errorMessage = null
        currentSeq = null
    }
}

private val ToolHitTint = Color(0xFF0D9488)

/**
 * In-session find overlay (Option A: Top Find Bar):
 * - While [SessionFindState.isListVisible] is true, displays a full-surface search input and
 *   server-backed match list across the entire session history.
 * - Tapping a match (or submitting from the keyboard) collapses the list into a compact floating
 *   top pill (`[ 🔍 query  3 / 14  |  ↑ ↓  |  × ]`) over the transcript, loads older history if
 *   needed, expands folded rows, and highlights matches.
 */
@Composable
internal fun SessionFindOverlay(
    state: SessionFindState,
    model: SessionReaderModel,
    oldestLoadedSeq: Long?,
    modifier: Modifier = Modifier,
) {
    val keyboard = LocalSoftwareKeyboardController.current
    val focusRequester = remember { FocusRequester() }
    val l10n by rememberUpdatedState(LocalOrbitL10n.current)

    // Debounced server query on every keystroke.
    LaunchedEffect(state.isOpen, state.query) {
        if (!state.isOpen) return@LaunchedEffect
        val trimmed = state.query.trim()
        if (trimmed.isEmpty()) {
            state.shownQuery = ""
            state.hits = emptyList()
            state.total = 0
            state.totalCapped = false
            state.cursor = null
            state.currentSeq = null
            state.isSearching = false
            state.errorMessage = null
            return@LaunchedEffect
        }
        state.isSearching = true
        state.errorMessage = null
        delay(SessionFindLogic.DEBOUNCE_MS)
        try {
            val res = model.searchEvents(trimmed)
            val changed = state.shownQuery != trimmed
            state.shownQuery = trimmed
            state.hits = res.hits
            state.total = res.total
            state.totalCapped = res.totalCapped
            if (changed) {
                state.cursor = null
                state.currentSeq = null
            }
            state.isSearching = false
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            state.isSearching = false
            state.errorMessage = l10n.t(Sessions.transcriptFindFailed)
        }
    }

    LaunchedEffect(state.isOpen, state.isListVisible, state.focusTick) {
        if (state.isOpen && state.isListVisible) {
            runCatching { focusRequester.requestFocus() }
            keyboard?.show()
        }
    }

    fun jumpTo(index: Int) {
        val hit = state.hits.getOrNull(index) ?: return
        state.cursor = index
        state.currentSeq = hit.seq
        state.isListVisible = false
        state.isJumping = true
        keyboard?.hide()
        model.jumpToSeq(hit.seq) {
            state.isJumping = false
        }
    }

    fun step(delta: Int) {
        val next = SessionFindLogic.stepIndex(state.cursor, delta, state.hits.size) ?: return
        jumpTo(next)
    }

    BackHandler(enabled = state.isOpen) {
        keyboard?.hide()
        state.close()
    }

    if (state.isListVisible) {
        SessionFindListSurface(
            state = state,
            oldestLoadedSeq = oldestLoadedSeq,
            focusRequester = focusRequester,
            onJump = ::jumpTo,
            onClose = {
                keyboard?.hide()
                state.close()
            },
            modifier = modifier,
        )
    } else {
        Box(modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
            SessionFindCompactPill(
                state = state,
                onReopen = { state.reopenList() },
                onPrev = { step(-1) },
                onNext = { step(1) },
                onClose = { state.close() },
            )
        }
    }
}

@Composable
private fun SessionFindListSurface(
    state: SessionFindState,
    oldestLoadedSeq: Long?,
    focusRequester: FocusRequester,
    onJump: (Int) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val l10n = LocalOrbitL10n.current
    Surface(
        modifier = modifier.fillMaxSize().testTag("session-find-sheet"),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(Modifier.fillMaxSize().imePadding()) {
            // Search input row
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .height(40.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.7f))
                        .padding(horizontal = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        painterResource(R.drawable.ic_search),
                        contentDescription = null,
                        modifier = Modifier.size(16.dp),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                        if (state.query.isEmpty()) {
                            Text(
                                l10n.t(Sessions.transcriptFindPlaceholder),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        BasicTextField(
                            value = state.query,
                            onValueChange = { state.query = it },
                            singleLine = true,
                            textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                            keyboardActions = KeyboardActions(onSearch = {
                                if (state.hits.isNotEmpty()) onJump(state.cursor ?: 0)
                            }),
                            modifier = Modifier
                                .fillMaxWidth()
                                .focusRequester(focusRequester)
                                .testTag("session-find-input"),
                        )
                    }
                    if (state.isSearching) {
                        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                    } else if (state.query.isNotEmpty()) {
                        Box(
                            modifier = Modifier
                                .size(24.dp)
                                .clip(CircleShape)
                                .clickable(role = Role.Button) { state.query = "" }
                                .semantics { contentDescription = l10n.t(Sessions.transcriptFindClear) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                painterResource(R.drawable.ic_close),
                                contentDescription = null,
                                modifier = Modifier.size(14.dp),
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
                Text(
                    l10n.t(Common.cancel),
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(role = Role.Button, onClick = onClose)
                        .padding(horizontal = 6.dp, vertical = 8.dp)
                        .testTag("session-find-cancel"),
                )
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            val trimmed = state.query.trim()
            when {
                state.errorMessage != null -> FindEmptyMessage(state.errorMessage!!)
                trimmed.isEmpty() -> FindEmptyMessage(l10n.t(Sessions.transcriptFindHint))
                state.isSearching && state.hits.isEmpty() -> {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
                            Text(l10n.t(Sessions.transcriptFindSearching), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                state.hits.isEmpty() -> FindEmptyMessage(l10n.t(Sessions.listNoMatches))
                else -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f))
                            .padding(horizontal = 14.dp, vertical = 7.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            FindWords.summary(state.hits.size, state.total, state.totalCapped, l10n),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            l10n.t(Sessions.transcriptFindNewestFirst),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.75f),
                        )
                    }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    LazyColumn(Modifier.fillMaxSize().testTag("session-find-results")) {
                        itemsIndexed(state.hits, key = { _, hit -> hit.seq }) { index, hit ->
                            SessionFindHitRow(
                                hit = hit,
                                query = state.shownQuery,
                                selected = state.cursor == index,
                                isOlder = oldestLoadedSeq != null && hit.seq < oldestLoadedSeq,
                                onClick = { onJump(index) },
                            )
                            if (index < state.hits.lastIndex) {
                                HorizontalDivider(
                                    modifier = Modifier.padding(start = 14.dp),
                                    color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FindEmptyMessage(text: String) {
    Box(Modifier.fillMaxSize().padding(horizontal = 32.dp), contentAlignment = Alignment.Center) {
        Text(
            text,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun SessionFindHitRow(
    hit: EventSearchHit,
    query: String,
    selected: Boolean,
    isOlder: Boolean,
    onClick: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val label = FindWords.hit(hit.type, hit.toolName, l10n)
    val isTool = SessionFindLogic.isToolHit(hit.type, hit.toolName)
    val time = remember(hit.ts, l10n) { WatchTime.format(hit.ts, java.time.Instant.now())?.let { SpanWords.ago(it, l10n) } }
    val snippet = remember(hit.snippet, query) {
        buildAnnotatedString {
            for (seg in SessionFindLogic.splitHighlight(hit.snippet, query)) {
                if (seg.match) withStyle(SpanStyle(background = FindHighlightAllBg)) { append(seg.text) }
                else append(seg.text)
            }
        }
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(if (selected) MaterialTheme.colorScheme.primary.copy(alpha = 0.10f) else Color.Transparent)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                label,
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                color = if (isTool) ToolHitTint else MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (isOlder) {
                Text(
                    l10n.t(Sessions.transcriptFindOlder),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .clip(RoundedCornerShape(4.dp))
                        .background(MaterialTheme.colorScheme.surfaceVariant)
                        .padding(horizontal = 5.dp, vertical = 1.dp),
                )
            }
            Spacer(Modifier.weight(1f))
            if (time != null) {
                Text(
                    time,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.8f),
                )
            }
        }
        Text(
            snippet,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun SessionFindCompactPill(
    state: SessionFindState,
    onReopen: () -> Unit,
    onPrev: () -> Unit,
    onNext: () -> Unit,
    onClose: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val status = FindWords.status(
        query = state.query,
        isSearching = state.isSearching,
        hitsCount = state.hits.size,
        total = state.total,
        totalCapped = state.totalCapped,
        cursor = state.cursor,
        l10n = l10n,
    )
    val noMatches = state.query.trim().isNotEmpty() && !state.isSearching && state.total == 0
    val hasHits = state.hits.isNotEmpty()

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(42.dp)
            .sessionHeaderPillSurface(CircleShape)
            .padding(start = 13.dp, end = 4.dp)
            .testTag("session-find-pill"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .fillMaxHeight()
                .clickable(role = Role.Button, onClick = onReopen)
                .semantics { contentDescription = l10n.t(Sessions.transcriptFindEdit) }
                .testTag("session-find-reopen"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            Icon(
                painterResource(R.drawable.ic_search),
                contentDescription = null,
                modifier = Modifier.size(15.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                state.shownQuery.ifEmpty { state.query },
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }

        if (state.isJumping) {
            CircularProgressIndicator(
                modifier = Modifier.padding(horizontal = 4.dp).size(14.dp),
                strokeWidth = 2.dp,
            )
        } else {
            Text(
                status,
                style = MaterialTheme.typography.labelMedium,
                color = if (noMatches) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }

        Box(
            Modifier
                .width(1.dp)
                .height(18.dp)
                .background(MaterialTheme.colorScheme.outlineVariant),
        )

        FindPillIconButton(
            iconRes = R.drawable.ic_chevron_down,
            contentDescription = l10n.t(Sessions.transcriptFindPrevious),
            enabled = hasHits,
            rotation = 180f,
            onClick = onPrev,
        )
        FindPillIconButton(
            iconRes = R.drawable.ic_chevron_down,
            contentDescription = l10n.t(Sessions.transcriptFindNext),
            enabled = hasHits,
            rotation = 0f,
            onClick = onNext,
        )
        FindPillIconButton(
            iconRes = R.drawable.ic_close,
            contentDescription = l10n.t(Sessions.transcriptFindClose),
            enabled = true,
            rotation = 0f,
            onClick = onClose,
        )
    }
}

@Composable
private fun FindPillIconButton(
    iconRes: Int,
    contentDescription: String,
    enabled: Boolean,
    rotation: Float,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .size(34.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { this.contentDescription = contentDescription },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(iconRes),
            contentDescription = null,
            modifier = Modifier.size(16.dp).rotate(rotation),
            tint = MaterialTheme.colorScheme.onSurface.copy(alpha = if (enabled) 1f else 0.35f),
        )
    }
}
