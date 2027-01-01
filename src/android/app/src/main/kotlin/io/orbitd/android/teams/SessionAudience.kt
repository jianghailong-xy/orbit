@file:OptIn(ExperimentalMaterial3Api::class)

package io.orbitd.android.teams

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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.core.teams.AccountSummary
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.core.teams.WorkKind
import io.orbitd.android.core.teams.WorkRef
import io.orbitd.android.core.teams.WorkScope
import io.orbitd.android.core.teams.WorkVisibility
import io.orbitd.android.management.AccountAvatar
import io.orbitd.android.reader.SESSION_HEADER_PILL_HEIGHT
import io.orbitd.android.reader.sessionHeaderPillSurface
import io.orbitd.android.ui.OrbitDropdownMenu
import kotlinx.coroutines.launch

// Who sees a session in a team (docs/mocks/team-accounts, board 5 ⑳; iOS SessionAudienceViews.swift): the lock in its title, the sheet
// the title opens, and the same choice for a session about to start. Nothing of it draws in a person's own account.

/** A session's or a task's title in the header's middle: the lock says it is private, and a press opens who can see it. A person's own
 * account keeps that place for the question the screen answers. */
@Composable
internal fun SessionTitleCapsule(title: String, work: WorkRef, page: WorkKind = WorkKind.SESSION, open: () -> Unit) {
    val locked = work.standing.visibility == WorkVisibility.ONLY_ME
    Row(Modifier.height(SESSION_HEADER_PILL_HEIGHT).sessionHeaderPillSurface(CircleShape)
        .clickable(onClickLabel = whoCanSee(page), role = Role.Button, onClick = open)
        .semantics { contentDescription = "$title, ${if (locked) "only you see it" else "shared with the team"}" }
        .padding(horizontal = 14.dp).testTag("session-audience"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        if (locked) Icon(painterResource(R.drawable.ic_lock), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurface)
        Text(title, Modifier.weight(1f, fill = false).clearAndSetSemantics {}, color = MaterialTheme.colorScheme.onSurface, maxLines = 1,
            overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
    }
}

private fun whoCanSee(page: WorkKind) = if (page == WorkKind.TASK) TeamAccounts.WHO_CAN_SEE_TASK else TeamAccounts.WHO_CAN_SEE_SESSION

/** Who can see a session, or the task where that is the [page]: it names what is shared and with how many before the button does it. The way back is here too, and says what
 * it cannot undo. [work] is as the page says now: somebody else may change it while this is open, and [changed] reads it again. */
@Composable
fun SessionAudienceSheet(work: WorkRef, page: WorkKind = WorkKind.SESSION, changed: () -> Unit = {}, close: () -> Unit) {
    val store = LocalAccountsStore.current ?: return
    val accounts = LocalAccounts.current
    val team = accounts.team ?: return
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    var handing by remember { mutableStateOf(false) }
    val private = work.standing.visibility == WorkVisibility.ONLY_ME
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 24.dp).testTag("session-audience-sheet"),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(whoCanSee(page), style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                AudienceRow(TeamAccounts.ONLY_ME, TeamAccounts.ONLY_ME_DETAIL, private) {
                    AccountAvatar(accounts.user?.name ?: accounts.user?.email.orEmpty(), LocalOwnPhoto.current, 32.dp, markStyle(32.dp))
                }
                AudienceRow(team.name, if (page == WorkKind.TASK) TeamAccounts.teamSeesTask(team.memberCount) else TeamAccounts.teamSees(team.memberCount, null), !private) { AccountMark(team, 32.dp) }
            }
            if (TeamAccounts.shares(accounts.role, work.standing, accounts.reader)) {
                Note(if (private) TeamAccounts.sharingNote(work, page) else TeamAccounts.privateNote(work, team.name, page))
                failure?.let { FailureLine(it) }
                Button(onClick = {
                    busy = true
                    scope.launch {
                        failure = store.setVisibility(work, if (private) WorkVisibility.TEAM else WorkVisibility.ONLY_ME)
                        busy = false
                        if (failure == null) { changed(); close() }
                    }
                }, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("session-audience-change"), enabled = !busy) {
                    BusyLabel(busy, if (private) TeamAccounts.share(team.name) else TeamAccounts.MAKE_PRIVATE)
                }
            } else {
                TeamRowLine(work.standing, scope = WorkScope.TEAM)
                Note(TeamAccounts.ONLY_IN_CHARGE_SHARES)
            }
            if (TeamAccounts.handsOver(accounts.role, work.standing, accounts.reader)) HandOverLink { handing = true }
        }
    }
    if (handing) HandOverSheet(work) { handing = false; changed() }
}

@Composable
private fun Note(text: String) = Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun AudienceRow(title: String, detail: String, chosen: Boolean, mark: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().background(if (chosen) MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.10f) else androidx.compose.ui.graphics.Color.Transparent,
        RoundedCornerShape(10.dp)).padding(horizontal = 10.dp, vertical = 9.dp).semantics(mergeDescendants = true) { selected = chosen },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        mark()
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (chosen) Icon(painterResource(R.drawable.ic_check), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
    }
}

/** Who will see the session a draft starts, changed here before it starts. [chosen] is null until the reader says so, which leaves it
 * to their choice in the team. */
@Composable
fun NewSessionAudience(chosen: WorkVisibility?, enabled: Boolean, modifier: Modifier = Modifier, choose: (WorkVisibility) -> Unit) {
    val accounts = LocalAccounts.current
    val store = LocalAccountsStore.current
    val team = accounts.team?.takeIf { accounts.role > AccountRole.VIEWER } ?: return
    LaunchedEffect(team.id) { if (accounts.visibilityDefault == null) store?.loadVisibilityDefault() }
    LaunchedEffect(enabled) { if (enabled && store?.sharesNextDraft == true) { store.sharesNextDraft = false; choose(WorkVisibility.TEAM) } }
    val shown = chosen ?: accounts.visibilityDefault ?: WorkVisibility.ONLY_ME
    var open by remember { mutableStateOf(false) }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Box {
            Row(Modifier.clip(CircleShape).border(1.dp, MaterialTheme.colorScheme.outlineVariant, CircleShape).clickable(enabled = enabled) { open = true }
                .semantics(mergeDescendants = true) { contentDescription = "Who sees this session"; role = Role.Button }
                .heightIn(min = 32.dp).padding(horizontal = 12.dp).testTag("new-session-audience"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                AudienceLabel(shown)
                Icon(painterResource(R.drawable.ic_chevron_down), null, Modifier.size(12.dp), tint = muted)
            }
            OrbitDropdownMenu(open, { open = false }) {
                listOf(WorkVisibility.ONLY_ME, WorkVisibility.TEAM).forEach { each ->
                    DropdownMenuItem(text = { AudienceLabel(each) }, onClick = { open = false; choose(each) },
                        trailingIcon = if (each == shown) ({ Icon(painterResource(R.drawable.ic_check), null, Modifier.size(16.dp)) }) else null,
                        modifier = Modifier.testTag("new-session-audience:${each.name}"))
                }
            }
        }
        Text(TeamAccounts.newSession(shown, team.name), style = MaterialTheme.typography.bodySmall, color = muted, textAlign = TextAlign.Center)
    }
}

/** "Only me" with its lock, or "Team". */
@Composable
private fun AudienceLabel(visibility: WorkVisibility) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        if (visibility == WorkVisibility.ONLY_ME) Icon(painterResource(R.drawable.ic_lock), null, Modifier.size(13.dp))
        Text(if (visibility == WorkVisibility.ONLY_ME) TeamAccounts.ONLY_ME else WorkScope.TEAM.label, style = MaterialTheme.typography.bodyMedium)
    }
}

/** In the composer's place for a viewer, who writes to no agent. */
@Composable
fun ViewerComposer(team: AccountSummary) {
    Text(TeamAccounts.viewsOnly(team.name), Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(24.dp))
        .padding(horizontal = 16.dp, vertical = 14.dp).testTag("viewer-composer"),
        style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
