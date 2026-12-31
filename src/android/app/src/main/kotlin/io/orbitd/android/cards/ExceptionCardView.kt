@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package io.orbitd.android.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.teams.AnswersToStrip
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.core.cards.*
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.projects.RunSettings
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.serialization.json.JsonObject

/**
 * A landing whose runner stopped reporting, work that landed without the owner's confirmation, or the pause only they can lift, as the
 * coordinator's conversation draws it (A08-17; iOS `OwnerItemCardView`). It opens with what has to happen next — the server's own
 * sentence, who is already fixing it, and the doors the server listed in their three weights, the server's `primaryAction` first, each with the line under it
 * saying what pressing it does — then the item's facts, then who owes the answer and for how long. `Review` is drawn only where the
 * merge card it points at is in this conversation ([mergeCard]) and brings it into view ([review]). A rerun or an observation in
 * flight is said under the facts (§4.7 H1), naming the project's main branch, [main]. The owner's own ending comes last and quietest,
 * and asks for the reason it is not allowed to go without. A card whose item the read no longer carries says so.
 */
@Composable
internal fun ExceptionCard(card: InteractionCard, fresh: Boolean, result: CardActionState, mergeCard: String?, open: (String) -> Unit,
    discuss: ((String) -> Unit)?, review: (String) -> Unit, main: String = RunSettings.defaultMainBranch, submit: (CardVerb, CardInput) -> Unit) {
    val row = card.source
    val words = ExceptionCardWords(LocalOrbitL10n.current)
    val gone = card.status == CardPreviews.stale
    val enabled = fresh && !result.busy && !result.uncertain && !result.settled
    // The reason a "Mark as handled" press would carry, and whether its panel is up: closing the panel keeps what was typed, and
    // only the door taking it clears it.
    var asking by rememberSaveable(card.key) { mutableStateOf(false) }
    var reason by rememberSaveable(card.key) { mutableStateOf("") }
    var marking by remember(card.key) { mutableStateOf(false) }
    LaunchedEffect(marking, result.settled) { if (marking && result.settled) { reason = ""; asking = false; marking = false } }
    // A door this client cannot make from here draws nothing, its line included: one the catalogue did not grant, or one the row
    // carries no address for; nor Resume for a team's viewer, whom the server refuses it.
    val mayWork = LocalAccounts.current.mayWork
    fun pressFor(action: String): (() -> Unit)? {
        val verb = ExceptionCards.verb(action)
        return when {
            verb == CardVerb.RESUME && !mayWork -> null
            verb != null -> if (verb !in card.actions) null else ({ submit(verb, CardInput()) })
            action == "OPEN_TASK_SESSION" -> ExceptionCards.openTaskSessionLink(row)?.let { link -> { open(link) } }
            action == "OPEN_COORDINATOR" -> row.obj("delivery")?.text("sessionId")?.let { id -> { open("orbit-session:$id") } }
            action == "REVIEW" -> row.text("promotionId")?.let { id -> { review(id) } }
            else -> null
        }
    }
    val tone = LocalOrbitColors.current.needsYou
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    // A repair task is live on the item (any `handledBy` not DONE or CANCELLED): the card says so once and asks nothing of the reader.
    val fixing = !gone && ExceptionCards.fixing(row)
    Column(Modifier.fillMaxWidth().testTag(card.key).alpha(if (gone) 0.72f else 1f)
        .background(tone.copy(alpha = 0.07f), RoundedCornerShape(14.dp)).border(1.dp, tone.copy(alpha = 0.28f), RoundedCornerShape(14.dp))
        .padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            // Work that landed without the owner's confirmation is about a merge into main, and wears the merge's mark.
            val glyph = when (row.text("kind")) {
                "FUSE_PAUSED" -> R.drawable.ic_pause
                "LANDED_WITHOUT_CONFIRMATION" -> R.drawable.ic_merge
                else -> R.drawable.ic_warning
            }
            Icon(painterResource(glyph), null, Modifier.size(18.dp), tint = tone)
            Text(words.title(row), Modifier.weight(1f, fill = !fixing).testTag("${card.key}:title"),
                style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold))
            // The "Fixing" tag beside the kind while a repair task is live (board card-ui-polish ①), in the blue the board's Handling
            // tag wears.
            if (fixing) {
                FixingTag("${card.key}:fixing-tag")
                Spacer(Modifier.weight(1f))
            }
        }
        AnswersToStrip()
        Text(words.provenance, style = MaterialTheme.typography.labelSmall, color = secondary)
        if (gone) {
            Text(words.gone, Modifier.testTag("${card.key}:gone"), style = MaterialTheme.typography.bodySmall, color = secondary)
            return@Column
        }
        Text(words.headingLine(row), Modifier.testTag("${card.key}:heading"), style = MaterialTheme.typography.bodyMedium)
        // While a repair task is live, the server's sentence and the handled-by line say the same thing twice (board card-ui-polish
        // ①): the block becomes the one line naming the task, and the doors wait under the facts as quiet links.
        if (fixing) FixingBlock(card.key, row, open)
        // What has to happen next and the doors that do it, ahead of the facts: it is what the reader came for.
        else Column(Modifier.fillMaxWidth().background(tone.copy(alpha = 0.08f), RoundedCornerShape(8.dp))
            .border(1.dp, tone.copy(alpha = 0.22f), RoundedCornerShape(8.dp)).padding(horizontal = 10.dp, vertical = 9.dp)
            .testTag("${card.key}:next"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(words.requiredAction(row), Modifier.testTag("${card.key}:required"),
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
            words.handledByLine(row)?.let {
                Text(it, Modifier.testTag("${card.key}:handled-by"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
            }
            words.cardPresses(row, mergeCard).forEach { press ->
                val verb = ExceptionCards.verb(press.action)
                val pressed = pressFor(press.action)
                // A door that sends is addressed by its request, as every card's are (`<card>:<verb>`); one that only looks by its action.
                val tag = "${card.key}:${verb?.name ?: press.action}"
                if (pressed != null) Door(tag, press.consequence) {
                    // The two ways onto the work and Review only look: they stay pressable while the card is being checked.
                    // Abandon ends the attempt and is drawn in the alarm's ink, as every end is (iOS `.red` on the same door).
                    Weighted(press.tier, press.label, if (verb == null) true else enabled, tag, danger = press.action == "ABANDON", onClick = pressed)
                }
            }
            CardDiscussion.context(card)?.let { context ->
                if (discuss != null) OutlinedButton(onClick = { discuss(context) }, Modifier.heightIn(min = 48.dp), enabled = fresh && !result.busy) {
                    Text(words.chatAboutThis)
                }
            }
            if (ExceptionCards.markable(row) && CardVerb.MARK_HANDLED in card.actions) Door("${card.key}:MARK_HANDLED", words.markHandledConsequence) {
                Weighted(ExceptionCards.PressTier.LINK, words.markHandled, enabled, "${card.key}:MARK_HANDLED") { asking = true }
            }
            result.message?.let {
                Text(it, Modifier.testTag("card-result"), style = MaterialTheme.typography.bodySmall,
                    color = if (result.uncertain) MaterialTheme.colorScheme.error else secondary)
            }
            if (result.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        }
        ExceptionFacts(card.key, row, open)
        // §4.7 H1: what is handling it while that runs — a rerun, or an observation of the line — and the reason it was asked for.
        words.handlingLine(row, main = main)?.let { line ->
            Column(Modifier.testTag("${card.key}:handling"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                FactRowView(card.key, ExceptionCards.FactRow(words.handlingLabel, line))
                words.handlingReason(row)?.let { FactRowView(card.key, ExceptionCards.FactRow(words.reasonLabel, it)) }
            }
        }
        // Every door a quiet link in one row with Chat about this, under the facts, while the repair runs (board card-ui-polish ①,
        // D1 = A; iOS `quietRow`). What a press came back with is said under the row, as the doors' block says it otherwise.
        if (fixing) {
            FlowRow(Modifier.fillMaxWidth().testTag("${card.key}:quiet"), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                // A pause keeps its one Resume, drawn quiet like the rest.
                (if (row.text("kind") == "FUSE_PAUSED") words.cardPresses(row, mergeCard) else words.presses(row, mergeCard, quiet = true))
                    .forEach { press ->
                        val verb = ExceptionCards.verb(press.action)
                        pressFor(press.action)?.let { pressed ->
                            QuietLink(press.label, if (verb == null) true else enabled, "${card.key}:${verb?.name ?: press.action}", pressed)
                        }
                    }
                CardDiscussion.context(card)?.let { context ->
                    if (discuss != null) QuietLink(words.chatAboutThis, fresh && !result.busy, "${card.key}:chat") { discuss(context) }
                }
                if (ExceptionCards.markable(row) && CardVerb.MARK_HANDLED in card.actions) {
                    QuietLink(words.markHandled, enabled, "${card.key}:MARK_HANDLED") { asking = true }
                }
            }
            result.message?.let {
                Text(it, Modifier.testTag("card-result"), style = MaterialTheme.typography.bodySmall,
                    color = if (result.uncertain) MaterialTheme.colorScheme.error else secondary)
            }
            if (result.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        }
        if (asking) ReasonPanel("${card.key}:mark-handled", "${card.key}:reason", words.markHandledTitle, words.markHandledBody,
            words.markHandledReason, words.markHandled, reason, { reason = it.take(ExceptionCards.markHandledMaxLength) }, enabled,
            back = { asking = false }) {
            marking = true; submit(CardVerb.MARK_HANDLED, CardInput(text = reason))
        }
        Text(words.ownerLine(row), Modifier.testTag("${card.key}:owner"), style = MaterialTheme.typography.labelSmall, color = secondary)
    }
}

/** "Fixing": the small blue tag beside the card's kind while a repair task is live (web `FIXING_TAG` in the Handling tag's tone). */
@Composable
private fun FixingTag(tag: String) {
    val blue = MaterialTheme.colorScheme.primary
    Text(ExceptionCardWords(LocalOrbitL10n.current).fixingTag, Modifier.testTag(tag).background(blue.copy(alpha = 0.16f), RoundedCornerShape(50))
        .border(1.dp, blue.copy(alpha = 0.35f), RoundedCornerShape(50)).padding(horizontal = 7.dp, vertical = 2.dp),
        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold), color = blue, maxLines = 1)
}

/** The one line a live repair is drawn as: "Being fixed in <task ↗>", each title a link to its task (the rest after a middot), and under
 * it what it asks of the reader — nothing unless it fails (iOS `fixingBlock`). An id that names no task is drawn as plain words rather
 * than as a link that could only do nothing. One annotated line, so a long title wraps inside the card. */
@Composable
private fun FixingBlock(key: String, row: JsonObject, open: (String) -> Unit) {
    val words = ExceptionCardWords(LocalOrbitL10n.current)
    val blue = MaterialTheme.colorScheme.primary
    val linkStyle = TextLinkStyles(SpanStyle(color = blue, fontWeight = FontWeight.SemiBold))
    val line = buildAnnotatedString {
        append("${words.beingFixedIn} ")
        words.liveRepairs(row).forEachIndexed { index, task ->
            if (index > 0) append(" · ")
            val title = "${task.text("title").orEmpty()} ↗"
            val id = task.text("taskId")?.takeIf { ObjectId.canonical(it) != null }
            if (id == null) append(title)
            else withLink(LinkAnnotation.Clickable("orbit-task:$id", linkStyle) { open("orbit-task:$id") }) { append(title) }
        }
    }
    Row(Modifier.fillMaxWidth().background(blue.copy(alpha = 0.10f), RoundedCornerShape(8.dp))
        .border(1.dp, blue.copy(alpha = 0.35f), RoundedCornerShape(8.dp)).padding(horizontal = 10.dp, vertical = 9.dp).testTag("$key:fixing"),
        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        CircularProgressIndicator(Modifier.padding(top = 2.dp).size(14.dp), color = blue, strokeWidth = 2.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(line, Modifier.testTag("$key:being-fixed"), style = MaterialTheme.typography.bodyMedium)
            Text(words.fixingNothingForYou, Modifier.testTag("$key:nothing-for-you"), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** A door while a repair runs: a quiet link in the tint, with no line under it — link text, as iOS draws it (`quietRow`'s plain
 * buttons), not a Material button, so the row wraps as words do. */
@Composable
private fun QuietLink(label: String, enabled: Boolean, tag: String, onClick: () -> Unit) {
    Text(label, Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(vertical = 6.dp).testTag(tag),
        style = MaterialTheme.typography.bodyMedium,
        color = if (enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.38f))
}

/** One door and, under it, the line that says what pressing it does. */
@Composable
private fun Door(tag: String, consequence: String, button: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        button()
        Text(consequence, Modifier.testTag("$tag:consequence"), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** A press in the weight the card gave it: the step it asks for filled, the other way to take it outlined, the rest a quiet link. */
@Composable
private fun Weighted(tier: ExceptionCards.PressTier, label: String, enabled: Boolean, tag: String, danger: Boolean = false, onClick: () -> Unit) {
    when (tier) {
        ExceptionCards.PressTier.PRIMARY -> Button(onClick, Modifier.heightIn(min = 48.dp).testTag(tag), enabled = enabled,
            colors = if (danger) ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error) else ButtonDefaults.buttonColors()) { Text(label) }
        ExceptionCards.PressTier.SECONDARY -> OutlinedButton(onClick, Modifier.heightIn(min = 48.dp).testTag(tag), enabled = enabled) { Text(label) }
        ExceptionCards.PressTier.LINK -> TextButton(onClick, Modifier.testTag(tag), enabled = enabled,
            contentPadding = PaddingValues(horizontal = 4.dp, vertical = 8.dp)) {
            Text(label, style = MaterialTheme.typography.bodyMedium, color = if (enabled) MaterialTheme.colorScheme.onSurfaceVariant else Color.Unspecified)
        }
    }
}

/** What happened, in the rows of the item's payload — or, for a row whose payload this build cannot read, what escalated and the
 * fact that opened it. */
@Composable
private fun ExceptionFacts(key: String, row: JsonObject, open: (String) -> Unit) {
    val words = ExceptionCardWords(LocalOrbitL10n.current)
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    when (val facts = words.facts(row)) {
        is ExceptionCards.Facts.DetailLine -> Column(Modifier.testTag("$key:facts"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            words.subject(row)?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = secondary) }
            if (facts.line.isNotEmpty()) Text(facts.line, style = MaterialTheme.typography.bodySmall, color = secondary)
        }
        is ExceptionCards.Facts.Rows -> Column(Modifier.testTag("$key:facts"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            facts.rows.forEach { FactRowView(key, it) }
        }
    }
    if (row.obj("baseline") != null) {
        var heldOpen by remember { mutableStateOf(false) }
        TextButton(onClick = { heldOpen = !heldOpen }) { Text(LandingCheckWords(LocalOrbitL10n.current).viewHeld) }
        if (heldOpen) row.strings("heldTaskIds").forEach { id -> TextButton(onClick = { open("orbit-task:$id") }) { Text(id) } }
    }

}

/** One fact: its label, and its value in the faces the model gave each run — a command in mono. */
@Composable
private fun FactRowView(key: String, fact: ExceptionCards.FactRow) {
    val words = ExceptionCardWords(LocalOrbitL10n.current)
    var expanded by rememberSaveable(key, fact.label) { mutableStateOf(false) }
    val long = fact.value.length > 120 || fact.value.contains('\n')
    Row(Modifier.fillMaxWidth().testTag("$key:fact:${fact.label}"), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(fact.label, Modifier.width(62.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            SelectionContainer {
                Text(buildAnnotatedString {
                    fact.runs.forEach { run ->
                        when (run.face) {
                            ExceptionCards.Face.PLAIN -> append(run.text)
                            ExceptionCards.Face.MONO -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(run.text) }
                        }
                    }
                }, style = MaterialTheme.typography.bodySmall, maxLines = if (long && !expanded) 3 else Int.MAX_VALUE, overflow = TextOverflow.Ellipsis)
            }
            if (long) Text(if (expanded) words.showLess else words.showDetails, Modifier.clickable(role = Role.Button) { expanded = !expanded },
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
        }
    }
}

/** A reason a door requires, asked for in place — the owner's own ending's: what the press does, the field, and
 * the press itself, which waits for a reason because an empty one is not a press. [tag] names the panel and its two buttons, [field]
 * the field. */
@Composable
private fun ReasonPanel(tag: String, field: String, title: String, body: String, label: String, confirmLabel: String, reason: String,
    edit: (String) -> Unit, enabled: Boolean, back: () -> Unit, confirm: () -> Unit) {
    val words = ExceptionCardWords(LocalOrbitL10n.current)
    val line = MaterialTheme.colorScheme.onSurface
    Column(Modifier.fillMaxWidth().background(line.copy(alpha = 0.04f), RoundedCornerShape(8.dp)).border(1.dp, line.copy(alpha = 0.12f), RoundedCornerShape(8.dp))
        .padding(horizontal = 10.dp, vertical = 9.dp).testTag("$tag-panel"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
        Text(body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        OutlinedTextField(reason, edit, Modifier.fillMaxWidth().testTag(field), enabled = enabled, minLines = 2, maxLines = 5,
            label = { Text(label) })
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(back, Modifier.heightIn(min = 48.dp).testTag("$tag-back")) { Text(words.back) }
            Button(confirm, Modifier.heightIn(min = 48.dp).testTag("$tag-confirm"), enabled = enabled && reason.isNotBlank()) {
                Text(confirmLabel)
            }
        }
    }
}
