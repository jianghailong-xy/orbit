package io.orbitd.android.assistant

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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.orbitd.android.R
import io.orbitd.android.attachments.ImageViewerPage
import io.orbitd.android.core.assistant.AssistantAnswer
import io.orbitd.android.core.assistant.AssistantCard
import io.orbitd.android.core.assistant.AssistantConversation
import io.orbitd.android.core.assistant.AssistantExchange
import io.orbitd.android.core.assistant.AssistantLogic
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.text.MarkdownText
import io.orbitd.android.ui.dismissKeyboardOnTap
import io.orbitd.android.ui.rememberDismissKeyboard

/** Opens images full screen: the pages, and the one pressed. */
internal typealias ViewImages = (List<ImageViewerPage>, Int) -> Unit

/** One conversation: each question, its answer with what it cites, the card the answer carries, and whether it answered. */
@Composable
internal fun AssistantConversationView(store: AssistantStore, id: String, links: AssistantLinks, view: ViewImages) {
    val l10n = LocalOrbitL10n.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(store, id, lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { store.follow(id) } }
    val conversation = store.conversations[id]
    val exchanges = remember(conversation?.messages) { AssistantLogic.exchanges(conversation?.messages.orEmpty()) }
    val scroll = rememberScrollState()
    // The end is followed only while the reader is at it; a new question or collection always brings it into view.
    val near = with(LocalDensity.current) { 40.dp.toPx() }
    var atEnd by remember { mutableStateOf(true) }
    LaunchedEffect(scroll) { snapshotFlow { scroll.isScrollInProgress to scroll.value }.collect { (moving, at) -> if (moving) atEnd = at >= scroll.maxValue - near } }
    suspend fun toEnd() = repeat(2) { withFrameNanos {}; scroll.scrollTo(scroll.maxValue) }
    LaunchedEffect(exchanges.size, conversation?.checks?.size) { atEnd = true; toEnd() }
    // "No" adds Still stuck under the answer, and its admin line once that is read.
    val vote = exchanges.lastOrNull()?.let { store.votes[AssistantLogic.answerId(id, it.index)] }
    LaunchedEffect(conversation?.status, conversation?.draft, scroll.viewportSize, vote, store.stuck[id]) { if (atEnd) toEnd() }
    Column(Modifier.fillMaxSize().dismissKeyboardOnTap(rememberDismissKeyboard()).verticalScroll(scroll).padding(horizontal = 16.dp, vertical = 16.dp).testTag("assistant-thread"),
        verticalArrangement = Arrangement.spacedBy(20.dp)) {
        conversation?.failure?.let { failure ->
            Text(failure.failureKind?.let { l10n.t(Common.helpAskClassifiedCause, mapOf("cause" to it.lowercase().replace(Regex("[._-]"), " "))) } ?: l10n.t(Common.helpAskUnclassifiedCause),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (conversation != null) exchanges.forEachIndexed { i, exchange -> key(exchange.index) { Exchange(store, conversation, exchanges, exchange, i, links, view) } }
        else if (store.readErrors[id] == null) Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        store.readErrors[id]?.let { AssistantError(it) }
    }
}

@Composable
private fun Exchange(store: AssistantStore, conversation: AssistantConversation, exchanges: List<AssistantExchange>, exchange: AssistantExchange, i: Int,
    links: AssistantLinks, view: ViewImages) {
    val l10n = LocalOrbitL10n.current
    val id = conversation.id
    val last = i == exchanges.lastIndex
    val working = last && conversation.working
    val draft = conversation.draft?.takeIf { working && it.isNotEmpty() }
    val parsed = remember(draft, exchange.answer) { if (draft != null) AssistantLogic.parseDraft(draft) else AssistantLogic.parseAnswer(exchange.answer) }
    val checks = AssistantLogic.checksUnder(conversation.checks, exchanges, i)
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Column(Modifier.align(Alignment.End).padding(start = 48.dp).background(assistantTones().bubble, RoundedCornerShape(18.dp))
            .padding(horizontal = 16.dp, vertical = 11.dp).testTag("assistant-question"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            AssistantImages(store, exchange.images, view)
            Text(exchange.question, style = MaterialTheme.typography.bodyLarge)
        }
        when {
            exchange.answer.isNotEmpty() || parsed.body.isNotEmpty() -> Answer(parsed, links)
            working -> Row(Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }.testTag("assistant-working"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
                Text(l10n.t(Common.helpAskLooking), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            else -> exchange.error?.let { AssistantError(it) }
        }
        // The answer's one proposal: an offer to check a machine only while it is the newest answer and nothing was collected from it.
        val card = exchange.card
        if (last && !working && card is AssistantCard.CheckMachine && checks.isEmpty()) CheckOfferCard(store, id, card.offer)
        checks.forEach { check -> key(check.id) { CheckCard(store, id, check, busy = conversation.working) } }
        if (card is AssistantCard.CopyCommand) CommandCard(card)
        AssistantLogic.actionUnder(conversation, exchange)?.let { ActionCard(store, id, it, links) }
        AssistantLogic.feedbackUnder(conversation, exchange)?.let { FeedbackCard(store, id, it, conversation.feedback, conversation.page?.label?.ifBlank { null }, view) }
        if (last && !working) {
            val vote = store.votes[AssistantLogic.answerId(id, exchange.index)]
            val asks = AssistantLogic.asksVerdict(conversation, exchange)
            if (asks) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(l10n.t(Common.helpAskDidThisAnswer), Modifier.weight(1f, fill = false), style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                FilterChip(vote == true, { store.vote(id, exchange.index, true) }, { Text(l10n.t(Common.helpYes)) }, Modifier.testTag("assistant-yes"))
                FilterChip(vote == false, { store.vote(id, exchange.index, false) }, { Text(l10n.t(Common.helpNo)) }, Modifier.testTag("assistant-no"))
            }
            if ((asks && vote == false) || (i == 0 && conversation.failure?.let { it.failureKind == null } == true)) StillStuck(store, id)
        }
    }
}

/** An answer: its words, the articles it cites and the pages it links to. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Answer(answer: AssistantAnswer, links: AssistantLinks) {
    val l10n = LocalOrbitL10n.current
    val current by rememberUpdatedState(answer to links)
    val open: (String) -> Unit = remember { { href ->
        val (shown, to) = current
        val source = AssistantLogic.citation(href)
        if (source == null) to.follow(href) else shown.sources.firstOrNull { it.n == source }?.let { to.path(it.path) }
    } }
    Column(Modifier.fillMaxWidth().testTag("assistant-answer"), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        MarkdownText(answer.body, open = open)
        if (answer.sources.isNotEmpty()) {
            val name = l10n.t(Common.helpAskSourcesAria)
            val shape = RoundedCornerShape(12.dp)
            Column(Modifier.fillMaxWidth().clip(shape).border(1.dp, assistantTones().line, shape).semantics { contentDescription = name }) {
                answer.sources.forEach { source ->
                    val label = l10n.t(Common.helpAskSourceTitled, mapOf("n" to source.n, "title" to source.title))
                    Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { links.path(source.path) }.heightIn(min = 44.dp).padding(horizontal = 12.dp, vertical = 8.dp)
                        .semantics(mergeDescendants = true) { contentDescription = label }.testTag("assistant-source"),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("${source.n}", Modifier.background(MaterialTheme.colorScheme.primary.copy(alpha = 0.12f), RoundedCornerShape(5.dp)).padding(horizontal = 6.dp, vertical = 1.dp),
                            fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.primary)
                        Text(source.title, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                        Icon(painterResource(R.drawable.ic_arrow_up_right), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        // A button whose page this account does not have is not drawn.
        val buttons = answer.buttons.mapNotNull { button -> AssistantLogic.resolveLink(button.href, links.account)?.let { button.label to it } }
        if (buttons.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            buttons.forEach { (label, path) -> OutlinedButton(onClick = { links.path(path) }, Modifier.testTag("assistant-link")) { Text("$label ›") } }
        }
    }
}

/** Under an answer the person said No to: say what is still wrong, or send the conversation to an admin. */
@Composable
private fun StillStuck(store: AssistantStore, id: String) {
    val l10n = LocalOrbitL10n.current
    LaunchedEffect(store, id) { store.loadStuck(id) }
    val stuck = store.stuck[id]
    val key = AssistantStore.STUCK + id
    val sending = store.pressing[key] == true
    val shape = RoundedCornerShape(16.dp)
    val tones = assistantTones()
    Column(Modifier.fillMaxWidth().clip(shape).border(1.dp, tones.line, shape).testTag("assistant-stuck")) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(l10n.t(Common.helpStuckTitle), Modifier.semantics { heading() }, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
            CardNote(l10n.t(Common.helpStuckSub))
        }
        HorizontalDivider(color = tones.line)
        StuckRow(l10n.t(Common.helpStuckRetry), null, enabled = true, done = false, "assistant-stuck-retry",
            mark = { Icon(painterResource(R.drawable.ic_edit), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant) }) {
            store.tellItAgain(id); store.focusAsked++
        }
        val sent = stuck?.sentToAdmin?.adminName
        val admin = sent ?: stuck?.admin?.name
        if (admin != null) {
            HorizontalDivider(color = tones.line)
            val name = mapOf("name" to admin)
            StuckRow(l10n.t(Common.helpStuckAskAdmin), when {
                sent != null -> l10n.t(Common.helpStuckSentToAdmin, name)
                sending -> l10n.t(Common.helpStuckSendingToAdmin, name)
                else -> l10n.t(Common.helpStuckAdminHint, name)
            }, enabled = sent == null && !sending, done = sent != null, "assistant-stuck-admin", mark = {
                Box(Modifier.size(28.dp).background(MaterialTheme.colorScheme.primary.copy(alpha = 0.14f), CircleShape), contentAlignment = Alignment.Center) {
                    Text(admin.trim().split(Regex("\\s+")).take(2).joinToString("") { it.take(1).uppercase() }, fontSize = 11.sp, fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.primary)
                }
            }) { store.askAdmin(id) }
        }
        store.failures[key]?.let { AssistantError(it, Modifier.padding(horizontal = 14.dp, vertical = 8.dp)) }
    }
}

@Composable
private fun StuckRow(title: String, note: String?, enabled: Boolean, done: Boolean, tag: String, mark: @Composable () -> Unit, press: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = press).heightIn(min = 52.dp).padding(horizontal = 14.dp, vertical = 8.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) { mark() }
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            note?.let { CardNote(it) }
        }
        Icon(painterResource(if (done) R.drawable.ic_check else R.drawable.ic_chevron_forward), null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
