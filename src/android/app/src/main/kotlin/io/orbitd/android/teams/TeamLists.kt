@file:OptIn(ExperimentalMaterial3Api::class)

package io.orbitd.android.teams

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.orbitd.android.R
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.core.teams.WorkScope
import io.orbitd.android.core.teams.WorkStanding
import io.orbitd.android.ui.LocalOrbitColors

// A team's lists: Mine or Team under the title, and what a row says of who sees it and who is in charge (docs/mocks/team-accounts,
// boards 4 and 5; iOS TeamListViews.swift). All of it draws nothing in a person's own account.

/** Whose work the list a row is in shows: it decides what the row's line says. */
val LocalWorkScope = compositionLocalOf { WorkScope.MINE }

/** The list opens on what the team shares where one of the team's pages asked for that. */
@Composable
fun OpensShared(show: () -> Unit) {
    val store = LocalAccountsStore.current ?: return
    LaunchedEffect(store.opensShared) { if (store.opensShared) { store.opensShared = false; show() } }
}

/** Mine | Team under a list's title, with how many each holds where that is known. */
@Composable
fun WorkScopeBar(scope: WorkScope, modifier: Modifier = Modifier, mine: Int? = null, team: Int? = null, select: (WorkScope) -> Unit) {
    if (LocalAccounts.current.team == null) return
    SingleChoiceSegmentedButtonRow(modifier.fillMaxWidth().semantics { contentDescription = "Whose work" }.testTag("work-scope")) {
        WorkScope.entries.forEachIndexed { index, each ->
            val count = if (each == WorkScope.MINE) mine else team
            SegmentedButton(selected = scope == each, onClick = { if (scope != each) select(each) }, icon = {},
                shape = SegmentedButtonDefaults.itemShape(index, WorkScope.entries.size), modifier = Modifier.testTag("work-scope:${each.name}")) {
                Text(listOfNotNull(each.label, count?.toString()).joinToString(" "), style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}

/** The line under a row's title: the lock and who sees it, or who is in charge, then the row's state; and in amber under it, what waits
 * on the reader. */
@Composable
fun TeamRowLine(standing: WorkStanding?, modifier: Modifier = Modifier, status: String? = null, waiting: String? = null, scope: WorkScope = LocalWorkScope.current) {
    val reader = LocalAccounts.current.reader ?: return
    if (standing == null) return
    val line = TeamAccounts.rowLine(standing, scope, reader, status, waiting)
    Column(modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        LockedLine(line)
        line.waitsOnYou?.let { Text(it, color = LocalOrbitColors.current.needsYou, style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
            maxLines = 1, overflow = TextOverflow.Ellipsis) }
    }
}

/** [line]'s own words, the lock before them where only its own people see what it is about. */
@Composable
internal fun LockedLine(line: TeamAccounts.RowLine, modifier: Modifier = Modifier, maxLines: Int = 1) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(modifier.testTag("team-row-line"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        if (line.locked) Icon(painterResource(R.drawable.ic_lock), null, Modifier.size(12.dp), tint = muted)
        Text(line.text, color = muted, style = MaterialTheme.typography.bodySmall, maxLines = maxLines, overflow = TextOverflow.Ellipsis)
    }
}

/** The person in charge, at the end of a row. */
@Composable
fun TeamRowMark(standing: WorkStanding?, modifier: Modifier = Modifier, size: Dp = 26.dp) {
    val reader = LocalAccounts.current.reader ?: return
    val member = standing?.let { TeamAccounts.rowPerson(it, reader) } ?: return
    val you = reader.isYou(member.userId)
    MemberMark(member, you, size, modifier.semantics { contentDescription = "In charge: ${if (you) "you" else member.shownName}" }.testTag("team-row-mark"))
}
