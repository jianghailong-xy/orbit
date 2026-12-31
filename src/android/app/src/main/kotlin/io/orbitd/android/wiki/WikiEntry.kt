package io.orbitd.android.wiki

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.i18n.generated.Wiki
import io.orbitd.android.core.i18n.generated.Common

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.directory.DirectoryData
import io.orbitd.android.directory.LoadingMessage
import io.orbitd.android.directory.StatusMessage
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.toast.OrbitToasts
import kotlinx.coroutines.launch
import java.time.Instant
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider

/** One entry's page, and the three forms its actions open (iOS `WikiEntryView` over `WikiEntryPage`). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WikiEntryScreen(store: WikiStore, route: OrbitRoute, data: DirectoryData, nav: WikiNav) {
    val l10n = LocalOrbitL10n.current
    val entryId = requireNotNull(route.id)
    val state by store.state.collectAsState()
    val scope = rememberCoroutineScope()
    val now = rememberMinuteClock()
    val clipboard = LocalClipboardManager.current
    var form by rememberSaveable { mutableStateOf<String?>(null) }
    var retiring by rememberSaveable { mutableStateOf(false) }
    var reason by rememberSaveable { mutableStateOf("") }
    var notice by rememberSaveable { mutableStateOf<String?>(null) }
    var noticeTitle by rememberSaveable { mutableStateOf(WikiCopy.entrySaveFailed(l10n)) }
    var menu by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    LaunchedEffect(entryId) { store.loadEntry(entryId) }
    DisposableEffect(entryId) { store.entryAppeared(entryId); onDispose { store.entryDisappeared(entryId) } }
    val detail = state.detail(entryId)
    // The cards this page names are asked for whenever what it names changes — on the first read and after every re-read.
    LaunchedEffect(detail) { detail?.let { store.noteLinkCards(wikiEntryCardRefs(it)) } }
    fun finish(answer: String?, done: String, failed: String) { if (answer != null) { noticeTitle = failed; notice = answer } else OrbitToasts.show(done) }
    PageBar.Bind(route, title = "", actions = if (detail == null) null else ({
        TextButton(onClick = { form = "edit" }, enabled = !state.busy, modifier = Modifier.testTag("wiki-entry-edit")) { Text(WikiCopy.edit(l10n)) }
        Box {
            IconButton(onClick = { menu = true }, enabled = !state.busy, modifier = Modifier.testTag("wiki-entry-more")) {
                Icon(painterResource(R.drawable.ic_more), "More actions")
            }
            OrbitDropdownMenu(menu, { menu = false }) {
                DropdownMenuItem(text = { Text(WikiCopy.supersede(l10n)) }, modifier = Modifier.testTag("wiki-entry-supersede"),
                    onClick = { menu = false; form = "supersede" })
                DropdownMenuItem(text = { Text(WikiCopy.retire(l10n), color = MaterialTheme.colorScheme.error) }, modifier = Modifier.testTag("wiki-entry-retire"),
                    onClick = { menu = false; retiring = true })
                OrbitMenuDivider()
                DropdownMenuItem(text = { Text(WikiCopy.copyLink(l10n)) }, modifier = Modifier.testTag("wiki-entry-copy-link"), onClick = {
                    menu = false
                    // The entry's page on the web — `/wiki/<space>/e/<id>` — the drawer's own Copy link.
                    val slug = state.spaces.firstOrNull { sameWikiId(it.id, detail.entry.spaceId) }?.slug ?: state.currentSpace?.slug
                    if (!slug.isNullOrEmpty()) {
                        clipboard.setText(AnnotatedString("${nav.server.trimEnd('/')}/wiki/$slug/e/${wikiPublicId(detail.entry.id)}"))
                        OrbitToasts.show(WikiCopy.linkCopied(l10n))
                    }
                })
            }
        }
    }))
    PullToRefreshBox(isRefreshing = refreshing, onRefresh = {
        scope.launch { refreshing = true; try { store.loadEntry(entryId) } finally { refreshing = false } }
    }, modifier = Modifier.fillMaxSize().testTag("wiki-entry")) {
        when {
            state.disabled -> WikiDisabledNote()
            detail != null -> WikiEntryPage(detail, now, state.busy, sessionTitle = { id ->
                state.linkTitle("session", id) ?: data.sessions.values.flatten().firstOrNull { ObjectId.same(it.id, id) }?.name
            }, sourceTitle = { source -> wikiSourceCard(source)?.let { (kind, id) -> state.linkTitle(kind, id) } },
                openSession = nav::session, openTask = nav::task,
                confirm = { scope.launch { finish(store.confirm(detail.entry), WikiModeCopy.confirmed(l10n), WikiCopy.entryConfirmFailed(l10n)) } },
                reject = { why -> scope.launch { finish(store.reject(detail.entry.id, why), WikiModeCopy.rejected(l10n), WikiCopy.entryRejectFailed(l10n)) } })
            state.isMissing(entryId) -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { StatusMessage(WikiCopy.noEntrySelected(l10n), "") }
            state.loadFailed(entryId) -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                StatusMessage(l10n.t(Wiki.entryLoadFailed), l10n.t(Wiki.checkConnection)) { scope.launch { store.loadEntry(entryId) } }
            }
            else -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingMessage(l10n.t(Common.loading)) }
        }
    }
    val shown = detail?.entry
    if (form != null && shown != null) WikiEntryForm(form == "edit", shown, close = { form = null }) { title, summary ->
        val edit = form == "edit"
        val answer = if (edit) store.edit(shown, title, summary) else store.supersede(shown, title, summary)
        finish(answer, if (edit) WikiCopy.saved(l10n) else WikiCopy.superseded(l10n), if (edit) WikiCopy.entrySaveFailed(l10n) else WikiCopy.entrySupersedeFailed(l10n))
        answer == null
    }
    if (retiring) AlertDialog(onDismissRequest = { retiring = false; reason = "" }, title = { Text(WikiCopy.retire(l10n)) },
        text = { Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(WikiCopy.retireNote(l10n))
            OutlinedTextField(reason, { reason = it }, Modifier.fillMaxWidth().testTag("wiki-retire-reason"), placeholder = { Text(WikiCopy.reasonPlaceholder(l10n)) })
        } },
        confirmButton = { TextButton(enabled = reason.isNotBlank(), modifier = Modifier.testTag("wiki-retire-confirm"), onClick = {
            val why = reason.trim(); reason = ""; retiring = false
            val entry = state.detail(entryId)?.entry
            // A retirement says why, as the web's does: no reason, no Retire.
            if (entry != null && why.isNotEmpty()) scope.launch { finish(store.retire(entry, why), WikiCopy.retired(l10n), WikiCopy.entryRetireFailed(l10n)) }
        }) { Text(WikiCopy.retireConfirm(l10n), color = if (reason.isNotBlank()) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.38f)) } },
        dismissButton = { TextButton(onClick = { retiring = false; reason = "" }) { Text(l10n.t(Common.cancel)) } })
    WikiRefusalAlert(noticeTitle, notice) { notice = null }
}

/** Edit or Supersede: the title and the one-line summary, and what the write does. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WikiEntryForm(edit: Boolean, entry: WikiEntry, close: () -> Unit, submit: suspend (String, String) -> Boolean) {
    val l10n = LocalOrbitL10n.current
    var title by rememberSaveable(edit, entry.id) { mutableStateOf(entry.title ?: "") }
    var summary by rememberSaveable(edit, entry.id) { mutableStateOf(entry.summary ?: "") }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val blank = title.isBlank() || summary.isBlank()
    WikiSheet(saving, close, Modifier.testTag("wiki-entry-form")) {
        SheetBar(if (edit) WikiCopy.edit(l10n) else WikiCopy.supersede(l10n), "Cancel", if (edit) WikiCopy.save(l10n) else WikiCopy.supersedeConfirm(l10n),
            confirmEnabled = !blank && !saving, confirmTag = "wiki-entry-form-save", cancel = close, cancelEnabled = !saving) {
            saving = true
            val newTitle = title.trim(); val newSummary = summary.trim()
            scope.launch { val landed = submit(newTitle, newSummary); saving = false; if (landed) close() }
        }
        Column(Modifier.padding(16.dp).imePadding(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedTextField(title, { title = it }, Modifier.fillMaxWidth().testTag("wiki-entry-form-title"), placeholder = { Text(WikiCopy.titlePlaceholder(l10n)) }, singleLine = true)
            OutlinedTextField(summary, { summary = it }, Modifier.fillMaxWidth().testTag("wiki-entry-form-summary"), placeholder = { Text(WikiCopy.summaryPlaceholder(l10n)) },
                minLines = 2, maxLines = 5)
            Text(if (edit) WikiCopy.editNote(l10n) else WikiCopy.supersedeNote(l10n), style = WikiType.label, color = WikiPalette.secondary)
            Spacer(Modifier.height(16.dp))
        }
    }
}

/** A sheet's own bar: Cancel, the title, and the confirming action (iOS's sheet navigation bar). */
@Composable
internal fun SheetBar(title: String, cancelLabel: String, confirmLabel: String?, confirmEnabled: Boolean, confirmTag: String,
    cancel: () -> Unit, cancelEnabled: Boolean = true, confirm: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        TextButton(onClick = cancel, enabled = cancelEnabled, modifier = Modifier.testTag("$confirmTag-cancel")) { Text(cancelLabel) }
        Text(title, Modifier.weight(1f), textAlign = TextAlign.Center, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (confirmLabel != null) TextButton(onClick = confirm, enabled = confirmEnabled, modifier = Modifier.testTag(confirmTag)) {
            Text(confirmLabel, fontWeight = FontWeight.SemiBold)
        } else Spacer(Modifier.width(64.dp))
    }
}

/** One entry, as an inset-grouped page: the head, then Details, Sources, Anchors, Where it's used and History. */
@Composable
private fun WikiEntryPage(detail: WikiEntryDetail, now: Instant, busy: Boolean, sessionTitle: (String) -> String?,
    sourceTitle: (WikiSource) -> String?, openSession: (String) -> Unit, openTask: (String) -> Unit, confirm: () -> Unit, reject: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val entry = detail.entry
    LazyColumn(Modifier.fillMaxSize().testTag("wiki-entry-list"), contentPadding = PaddingValues(bottom = 24.dp)) {
        item(key = "head") { EntryHead(detail, now, busy, confirm, reject) }
        // Details
        val rows = WikiLogic.fieldRows(entry.kind, entry.fields, l10n = l10n)
        sectionHeader(WikiCopy.details(l10n))
        // A section with no rows is its header alone, as an empty inset-grouped section is on iOS.
        if (rows.isNotEmpty()) item(key = "details") {
            WikiCard {
                rows.forEach { row ->
                    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(row.label, style = WikiType.label, color = WikiPalette.secondary)
                        SelectionContainer { Column { row.lines.forEach { Text(it, style = WikiType.prose) } } }
                    }
                }
            }
        }
        // Sources
        sectionHeader(WikiCopy.sources(l10n), detail.sources.size)
        item(key = "sources") {
            WikiCard {
                if (detail.sources.isEmpty()) CardNote(WikiCopy.noSources(l10n))
                detail.sources.forEachIndexed { i, source ->
                    if (i > 0) HorizontalDivider(Modifier.padding(start = 16.dp))
                    SourceRow(source, sourceTitle(source), openSession, openTask)
                }
            }
        }
        // Anchors
        val anchors = entry.anchors.orEmpty()
        sectionHeader(WikiCopy.anchors(l10n), anchors.size)
        item(key = "anchors") {
            WikiCard {
                if (anchors.isEmpty()) CardNote(WikiCopy.noAnchors(l10n))
                anchors.forEach { anchor ->
                    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("◎", Modifier.clearAndSetSemantics {}, style = WikiType.meta, color = WikiPalette.secondary)
                        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            SelectionContainer { Text(WikiLogic.anchorLabel(anchor), style = WikiType.mono) }
                            if (WikiLogic.anchorDeferred(anchor)) Text(WikiCopy.anchorDeferred(l10n), style = WikiType.label, color = WikiPalette.secondary)
                            WikiMarkText(WikiLogic.anchorStateMark(anchor, l10n = l10n))
                        }
                    }
                }
            }
            // What re-checks the anchors, said only when there are some to re-check.
            if (anchors.isNotEmpty()) Text(WikiCopy.anchorsNote(l10n), Modifier.padding(horizontal = 32.dp, vertical = 4.dp), style = WikiType.label, color = WikiPalette.secondary)
        }
        // Where it's used
        sectionHeader(WikiCopy.whereUsed(l10n))
        item(key = "used") {
            WikiCard {
                val note = WikiModeLogic.whereUsedNote(entry.status, entry.trust, l10n = l10n)
                note?.let { CardNote(it) }
                if (detail.exposure.isEmpty()) { if (note == null) CardNote(WikiCopy.noUseYet(l10n)) }
                else {
                    val pushed = detail.exposure.filter { it.channel == "push" }.mapNotNull { it.sessionId }.toSet().size
                    val fetched = detail.exposure.count { it.channel == "get" }
                    Text(WikiCopy.pushedTo(pushed, fetched, l10n = l10n), Modifier.padding(horizontal = 16.dp, vertical = 8.dp), style = WikiType.subtext)
                    detail.exposure.take(3).forEach { row -> ExposureRow(row, now, sessionTitle, openSession) }
                }
            }
        }
        // History
        sectionHeader(WikiCopy.history(l10n))
        item(key = "history") {
            WikiCard {
                if (detail.history.isEmpty()) CardNote(WikiCopy.noHistory(l10n))
                detail.history.forEachIndexed { index, revision ->
                    HistoryRow(revision, if (index == 0) detail.history.getOrNull(1) else null, now)
                }
            }
        }
    }
}

private fun LazyListScope.sectionHeader(title: String, count: Int? = null) {
    item(key = "header:$title") {
        Row(Modifier.padding(start = 32.dp, end = 32.dp, top = 18.dp, bottom = 4.dp).semantics(mergeDescendants = true) { heading() }, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(title, style = WikiType.label.copy(fontWeight = FontWeight.SemiBold), color = WikiPalette.secondary)
            if (count != null) Text("$count", style = WikiType.label, color = WikiPalette.secondary)
        }
    }
}

@Composable
private fun CardNote(text: String) {
    Text(text, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), style = WikiType.label, color = WikiPalette.secondary)
}

/** The kind and topics, the title, trust/anchor/pinned/web-derived chips, the owner's answers and the mark bar. */
@Composable
private fun EntryHead(detail: WikiEntryDetail, now: Instant, busy: Boolean, confirm: () -> Unit, reject: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val entry = detail.entry
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val topics = entry.topics.orEmpty().joinToString(" · ")
        Text(buildAnnotatedString {
            withStyle(SpanStyle(color = if (entry.kind == "pitfall") WikiPalette.amber else WikiPalette.secondary)) { append(wikiKindGlyph(entry.kind) + " ") }
            withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(WikiCopy.kindLabel(entry.kind, l10n = l10n)) }
            if (topics.isNotEmpty()) withStyle(SpanStyle(color = WikiPalette.secondary)) { append(" · $topics") }
        }, style = WikiType.label, maxLines = 1, overflow = TextOverflow.Ellipsis)
        SelectionContainer {
            Text(entry.displayTitle, Modifier.semantics { heading() }.testTag("wiki-entry-title"),
                style = MaterialTheme.typography.headlineMedium.copy(fontWeight = FontWeight.Bold),
                textDecoration = if (entry.isEnded) TextDecoration.LineThrough else null)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (WikiCopy.trustLabel(entry.trust, l10n = l10n).isNotEmpty()) WikiBadge(WikiCopy.trustLabel(entry.trust, l10n = l10n), WikiLogic.trustTone(entry.trust), check = entry.trust == "confirmed")
            WikiLogic.anchorMark(entry.anchorState, entry.anchorCheckedRef, l10n = l10n)?.let { mark ->
                WikiBadge((if (mark.tone == WikiTone.GREEN) "" else "⚠ ") + mark.word, mark.tone, check = mark.tone == WikiTone.GREEN)
            }
            if (entry.pinned == true) WikiBadge(WikiCopy.pinned(l10n), WikiTone.MUTED)
            if (entry.tainted == true) WikiBadge(WikiCopy.webDerived(l10n), WikiTone.AMBER)
        }
        // What a review mode applied: the owner's two answers under the head, then what its mark means for agents.
        if (WikiModeLogic.answerable(entry.status, entry.trust)) EntryAnswers(entry, busy, confirm, reject)
        WikiModeLogic.banner(entry.status, entry.trust, entry.tainted == true, l10n = l10n)?.let { MarkBar(detail, it, now) }
    }
}

/** Confirm (for what agents are not sent yet) and Reject ▾, two large buttons side by side. */
@Composable
private fun EntryAnswers(entry: WikiEntry, busy: Boolean, confirm: () -> Unit, reject: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    var reasons by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (WikiModeLogic.canConfirm(entry.status, entry.trust)) Button(onClick = confirm, enabled = !busy,
            modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("wiki-entry-confirm")) {
            // Said without its tick (TalkBack handed "✓ Confirm" to the voice as written).
            Text("✓ " + WikiModeCopy.confirm(l10n), Modifier.semantics { contentDescription = WikiModeCopy.confirm(l10n) }) }
        Box(Modifier.weight(1f)) {
            OutlinedButton(onClick = { reasons = true }, enabled = !busy, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("wiki-entry-reject"),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)) {
                Text(WikiCopy.reject(l10n) + " ▾", Modifier.semantics { contentDescription = WikiCopy.reject(l10n) }) }
            OrbitDropdownMenu(reasons, { reasons = false }) {
                // The four reasons, headed by where the reason goes.
                Text(WikiModeCopy.rejectOnRecord(l10n), Modifier.padding(horizontal = 16.dp, vertical = 8.dp), style = WikiType.label, color = WikiPalette.secondary)
                WikiCopy.rejectReasons.forEach { reason ->
                    DropdownMenuItem(text = { Text(WikiCopy.rejectReasonLabel(reason, l10n = l10n)) }, modifier = Modifier.testTag("wiki-entry-reject:$reason"),
                        onClick = { reasons = false; reject(reason) })
                }
            }
        }
    }
}

/** The bar under the head: the mark's word and what it means, then who checked it and who applied it. */
@Composable
private fun MarkBar(detail: WikiEntryDetail, banner: WikiModeLogic.Banner, now: Instant) {
    val l10n = LocalOrbitL10n.current
    val entry = detail.entry
    val current = detail.history.maxByOrNull { it.revision ?: 0 }
    val verification = detail.verification
    val line = WikiModeLogic.checkedLine(verification?.verdict, verification?.model, entry.tainted == true,
        current?.let { historyWord(it, l10n, LocalAccounts.current.reader) }, current?.createdAt?.let { WikiDate.relative(it, now, l10n = l10n) }, verification?.evidence, l10n = l10n)
    val tone = WikiPalette.color(banner.tone)
    Row(Modifier.fillMaxWidth().background(if (banner.tone == WikiTone.AMBER) WikiPalette.amberWash else tone.copy(alpha = if (banner.tone == WikiTone.MUTED) 0.08f else 0.12f),
        RoundedCornerShape(10.dp)).padding(10.dp).testTag("wiki-entry-mark"), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(when (banner.tone) { WikiTone.AMBER -> "🌐"; WikiTone.GREEN -> "✓"; else -> "ⓘ" }, Modifier.clearAndSetSemantics {}, color = tone, style = WikiType.label)
        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(buildAnnotatedString {
                withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = tone)) { append(banner.lead) }
                append(" · " + banner.text)
            }, style = WikiType.label)
            if (line.isNotEmpty()) Text(line, style = WikiType.meta, color = WikiPalette.secondary)
        }
    }
}

/** Who wrote a revision, in the History section's own words. */
internal fun historyWord(revision: WikiRevision, l10n: OrbitL10n = wikiEnL10n, reader: TeamAccounts.Reader? = null) = when (revision.authorKind) {
    "owner" -> WikiCopy.historyConfirmedBy(l10n, reader?.decidedBy(revision.authorUserId, l10n)); "maintenance" -> WikiCopy.historyMaintenance(l10n); "system" -> WikiCopy.historySystem(l10n)
    else -> WikiCopy.historyProposedBy(l10n)
}

/** A kind's glyph (iOS `WikiGlyph.kind`, the web's kind icons). */
internal fun wikiKindGlyph(kind: String?) = when (kind) {
    "principle" -> "📌"; "convention" -> "📏"; "decision" -> "⑂"; "pitfall" -> "⚠"; "recipe" -> "☰"; "concept" -> "📖"; else -> "▤"
}

/** The task or session a source cites, as the link card the web draws for it — a turn names its session. */
internal fun wikiSourceCard(source: WikiSource): Pair<String, String>? {
    val ref = source.ref?.takeIf { ObjectId.canonical(it) != null } ?: return null
    return when (source.kind) {
        "task" -> "task" to ref
        "turn" -> if (source.locator["turnId"] == null) null else "session" to ref
        else -> null
    }
}

/** Every card an entry's page names: its sources' tasks and sessions, and the sessions it was handed to. */
internal fun wikiEntryCardRefs(detail: WikiEntryDetail): List<Pair<String, String>> =
    detail.sources.mapNotNull(::wikiSourceCard) +
        detail.exposure.mapNotNull { it.sessionId?.takeIf { id -> ObjectId.canonical(id) != null }?.let { id -> "session" to id } }

/** A source kind's glyph (iOS `WikiGlyph.source`). */
private fun sourceGlyph(kind: String?) = when (kind) {
    "turn" -> "💬"; "task" -> "☑"; "commit" -> "⑂"; "merge_receipt" -> "⤚"; "tool_call" -> "🔧"; else -> "▤"
}

/** A source: the record it cites, and the quote it was cited for with whether the server found it there. A task or a session opens. */
@Composable
private fun SourceRow(source: WikiSource, title: String?, openSession: (String) -> Unit, openTask: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val opens = source.kind == "task" || (source.kind == "turn" && source.locator["turnId"] != null)
    val ref = source.ref
    Column(Modifier.fillMaxWidth().clickable(enabled = opens && ref != null, role = Role.Button) {
        if (ref != null) { if (source.kind == "task") openTask(ref) else if (source.kind == "turn") openSession(ref) }
    }.padding(horizontal = 16.dp, vertical = 10.dp).testTag("wiki-source:${source.id}"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(sourceGlyph(source.kind), Modifier.clearAndSetSemantics {}, style = WikiType.meta, color = MaterialTheme.colorScheme.primary)
            // A turn is shown as the session it is in when it names one, as the web's card does.
            Text(if (source.kind == "turn" && opens) "Session" else WikiLogic.sourceWord(source.kind, l10n = l10n), style = WikiType.label.copy(fontWeight = FontWeight.SemiBold))
            if (title == null) Text(WikiLogic.sourceRef(source), Modifier.weight(1f), style = WikiType.mono.copy(fontSize = WikiType.meta.fontSize), color = WikiPalette.secondary,
                maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            else Spacer(Modifier.weight(1f))
            if (opens) Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(12.dp), tint = WikiPalette.secondary)
        }
        if (title != null) Text(title, Modifier.testTag("wiki-source-title:${source.id}"), maxLines = 3, overflow = TextOverflow.Ellipsis,
            style = WikiType.prose.copy(fontWeight = FontWeight.SemiBold),
            color = if (opens) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
        val quote = source.quote
        if (!quote.isNullOrEmpty()) {
            SelectionContainer {
                Text(quote, Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.05f), RoundedCornerShape(8.dp)).padding(8.dp),
                    style = WikiType.mono)
            }
            Text(if (source.quoteVerified == true) WikiCopy.quoteVerified(l10n) else WikiCopy.quoteUnverified(l10n), Modifier.fillMaxWidth(), textAlign = TextAlign.End,
                style = WikiType.meta.copy(fontWeight = FontWeight.SemiBold),
                color = if (source.quoteVerified == true) io.orbitd.android.ui.LocalOrbitColors.current.success else WikiPalette.secondary)
        }
    }
}

@Composable
private fun ExposureRow(row: WikiExposure, now: Instant, sessionTitle: (String) -> String?, openSession: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val id = row.sessionId
    val title = id?.let(sessionTitle) ?: id?.let { l10n.t(Wiki.sessionShort, mapOf("id" to it.take(8))) } ?: l10n.t(Wiki.sessionWithoutId)
    val how = if (row.channel == "push") WikiCopy.pushedAtStart(l10n) else "wiki_get"
    val time = row.at?.let { WikiDate.relative(it, now, l10n = l10n) }
    Row(Modifier.fillMaxWidth().clickable(enabled = id != null, role = Role.Button) { id?.let(openSession) }.heightIn(min = 48.dp)
        .padding(horizontal = 16.dp, vertical = 8.dp).testTag("wiki-exposure:${id ?: "none"}"), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = WikiType.prose, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(listOfNotNull(how, time).joinToString(" · "), style = WikiType.label, color = WikiPalette.secondary)
        }
        WikiBadge(if (row.channel == "push") WikiCopy.pushedBadge(l10n) else WikiCopy.fetchedBadge(l10n), WikiTone.MUTED)
    }
}

/** One revision: its number, who wrote it, and when — the newest with the way back to the one before it. */
@Composable
private fun HistoryRow(revision: WikiRevision, next: WikiRevision?, now: Instant) {
    val l10n = LocalOrbitL10n.current
    var meta = revision.createdAt?.let { WikiDate.relative(it, now, l10n = l10n) } ?: ""
    next?.revision?.let { meta += " · " + WikiCopy.compareWith(it, l10n = l10n) }
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(WikiCopy.revision(revision.revision ?: 0, l10n = l10n), Modifier.background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f), CircleShape)
            .padding(horizontal = 6.dp, vertical = 2.dp), style = WikiType.mono.copy(fontSize = WikiType.meta.fontSize, fontWeight = FontWeight.SemiBold))
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(historyWord(revision, l10n, LocalAccounts.current.reader), style = WikiType.prose.copy(fontWeight = FontWeight.SemiBold))
            if (meta.isNotEmpty()) Text(meta, style = WikiType.label, color = WikiPalette.secondary)
        }
    }
}
