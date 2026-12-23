@file:OptIn(ExperimentalMaterial3Api::class)

package io.orbitd.android.teams

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.cards.CardFamily
import io.orbitd.android.core.cards.CardPreviews
import io.orbitd.android.core.cards.InteractionCard
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.teams.AccountMember
import io.orbitd.android.core.teams.CardDecider
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.core.teams.WorkRef
import io.orbitd.android.core.teams.WorkStanding
import kotlinx.coroutines.launch

// A card in a team waits for one person, and everybody else who sees it sees whose answer that is with its buttons off
// (docs/mocks/team-accounts, board 5 ㉑; iOS CardAnswerViews.swift). None of it draws in a person's own account, where every card is
// theirs.

/** Whose answer a card waits for, where it is not the reader's. */
data class CardAnswerer(val said: String, val waitingOn: String, val person: AccountMember?)

/** Set over a card that waits for somebody else: its buttons and fields are off, under [AnswersToStrip]. */
val LocalCardAnswerer = compositionLocalOf<CardAnswerer?> { null }
/** Set in a review, whose footer then holds the handover link with the buttons ([ReviewHandOverLink]). */
private val LocalCardHandOver = compositionLocalOf<(() -> Unit)?> { null }
/** The work the cards in a conversation are about, for the line that says who will see what they create. */
private val LocalCardWork = compositionLocalOf<WorkRef?> { null }

/**
 * Says who answers the card in [content], and under it lets an Admin put somebody else in charge, who then decides in their own name.
 * A card about work answers to the person in charge of it, and the engine's own to the member whose turn it is ([byTurn]), which being
 * in charge does not change. [inReview]: the review's footer draws the handover link instead.
 */
@Composable
fun AnsweredBy(decider: CardDecider?, work: WorkRef?, byTurn: Boolean = false, inReview: Boolean = false, content: @Composable () -> Unit) {
    val accounts = LocalAccounts.current
    val reader = accounts.reader
    val said = if (reader == null) null else TeamAccounts.answersTo(decider, reader, byTurn)
    if (decider == null || said == null) { CompositionLocalProvider(LocalCardWork provides work, content = content); return }
    val handsOver = work != null && !byTurn && !decider.admins && TeamAccounts.handsOver(accounts.role, work.standing, reader)
    var handing by remember { mutableStateOf(false) }
    CompositionLocalProvider(LocalCardWork provides work,
        LocalCardAnswerer provides CardAnswerer(said, TeamAccounts.waitingOn(decider, reader),
            if (decider.admins) null else reader?.members?.member(decider.userId)),
        LocalCardHandOver provides if (handsOver && inReview) ({ handing = true }) else null) {
        if (inReview) content()
        else Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            content()
            if (handsOver) HandOverLink(Modifier.padding(horizontal = 4.dp)) { handing = true }
        }
    }
    if (handing && work != null) HandOverSheet(work) { handing = false }
}

/** One of a conversation's own cards: an approval says who answers it, and any other answers to whoever is in charge of the work. A card
 * that asks nothing any more answers to nobody. */
@Composable
fun CardAnsweredBy(card: InteractionCard, work: WorkRef?, inReview: Boolean = false, content: @Composable () -> Unit) {
    val asks = card.actions.isNotEmpty() || card.family == CardFamily.EXCEPTION && card.status != CardPreviews.stale
    val approval = card.key.startsWith("approval:")
    AnsweredBy(if (!asks) null else if (approval) CardDecider.of(card.source) else whoeverIsInCharge(work?.standing), work,
        byTurn = approval && TeamAccounts.answersByTurn(card.source.text("toolName")), inReview = inReview, content = content)
}

/** Who a card that names nobody answers to. */
@Composable
fun whoeverIsInCharge(standing: WorkStanding?): CardDecider? = LocalAccounts.current.let { TeamAccounts.decider(standing, it.role, it.reader) }

/** Over a card's buttons: whose they are. Nothing where they are the reader's. */
@Composable
fun AnswersToStrip(modifier: Modifier = Modifier) {
    val answerer = LocalCardAnswerer.current ?: return
    Row(modifier.fillMaxWidth().background(MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.10f), RoundedCornerShape(8.dp))
        .padding(horizontal = 10.dp, vertical = 8.dp).semantics(mergeDescendants = true) {}.testTag("card-answers-to"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        answerer.person?.let { MemberMark(it, size = 20.dp) }
        Text(answerer.said, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** Under a review's buttons, where the reader may put somebody else in charge. */
@Composable
fun ReviewHandOverLink(modifier: Modifier = Modifier) { LocalCardHandOver.current?.let { HandOverLink(modifier, it) } }

@Composable
internal fun HandOverLink(modifier: Modifier = Modifier, open: () -> Unit) {
    Column(modifier.fillMaxWidth()) {
        Text(TeamAccounts.HAND_OVER, Modifier.clickable(role = Role.Button, onClick = open).padding(vertical = 4.dp).testTag("card-hand-over"),
            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.primary)
        Text(TeamAccounts.HAND_OVER_CAPTION, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** Where what a card creates goes (board 3 ⑬): the account, who will see it, who it answers to and whose machine it uses. Said to a
 * person in more than one account. */
@Composable
fun CardWhereLine(decider: CardDecider?, intoProject: Boolean = false, modifier: Modifier = Modifier) {
    val accounts = LocalAccounts.current
    val account = accounts.current?.takeIf { accounts.several } ?: return
    val line = TeamAccounts.whereLine(account, LocalCardWork.current?.standing?.visibility, intoProject, decider, accounts.reader)
    Column(modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.testTag("card-where"), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        AccountChip(account)
        LockedLine(line, maxLines = 4)
    }
}

/** Who decides from now on, chosen among the members who work in the team. */
@Composable
fun HandOverSheet(work: WorkRef, close: () -> Unit) {
    val store = LocalAccountsStore.current ?: return
    val accounts = LocalAccounts.current
    val reader = accounts.reader
    val scope = rememberCoroutineScope()
    var chosen by remember { mutableStateOf<AccountMember?>(null) }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    ModalBottomSheet(onDismissRequest = { if (!busy) close() }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 24.dp).testTag("hand-over"),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = close, enabled = !busy) { Text("Cancel") }
                Text(TeamAccounts.HAND_OVER_TITLE, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                TextButton(onClick = {
                    val member = chosen ?: return@TextButton
                    busy = true
                    scope.launch { failure = store.putInCharge(work, member); busy = false; if (failure == null) close() }
                }, Modifier.testTag("hand-over-save"), enabled = chosen != null && !busy) { BusyLabel(busy, TeamAccounts.PUT_IN_CHARGE) }
            }
            Text(TeamAccounts.handOverLead(work, reader), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            TeamCard {
                TeamAccounts.successors(work.standing, reader).forEachIndexed { index, member ->
                    if (index > 0) HorizontalDivider(Modifier.padding(start = 52.dp), color = MaterialTheme.colorScheme.outlineVariant)
                    val you = reader?.isYou(member.userId) == true
                    Row(Modifier.fillMaxWidth().selectable(chosen == member, enabled = !busy, role = Role.RadioButton) { chosen = member }
                        .padding(horizontal = 14.dp, vertical = 12.dp).testTag("hand-over:${member.userId}"),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        MemberMark(member, you)
                        Text(if (you) "${member.shownName} (you)" else member.shownName, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                        if (chosen == member) Icon(painterResource(R.drawable.ic_check), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
                    }
                }
            }
            failure?.let { FailureLine(it) }
        }
    }
}
