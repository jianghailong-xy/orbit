package io.orbitd.android.management

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * Teams, on the page of a machine of one's own (docs/mocks/team-accounts, board 8): a row for each team its person is in, saying what
 * the machine does for it, that opens the card. Every sentence is the server's (GET runners/:id/teams). Nothing for somebody in no team.
 * [change] adds the machine to a team, opens it or closes it, or with null takes it back; it answers why it did not go through.
 */
@Composable
internal fun RunnerTeamsSection(answer: JsonObject?, change: suspend (String, Boolean?) -> String?) {
    val teams = answer?.list("teams").orEmpty()
    val card = answer?.obj("card")
    if (teams.isEmpty() || card == null) return
    // The team whose card is up, as it was when it was opened.
    var showing by remember { mutableStateOf<JsonObject?>(null) }
    FormSection(RunnerCopy.TEAMS) {
        teams.forEachIndexed { index, team ->
            if (index > 0) HorizontalDivider()
            Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { showing = team }.padding(vertical = 10.dp).testTag("runner-team:${team.text("id")}"),
                verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(team.text("name"))
                    Text(team.text("line"), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                }
                Spacer(Modifier.width(8.dp)); Chevron()
            }
        }
    }
    showing?.let { team -> RunnerTeamSheet(team, card, { change(team.text("id"), it) }) { showing = null } }
}

/** The card: what adding the machine means, the switch that opens it to the rest of the team, and taking it back. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RunnerTeamSheet(team: JsonObject, card: JsonObject, change: suspend (Boolean?) -> String?, close: () -> Unit) {
    val added = team.str("addedAt") != null
    var opened by remember { mutableStateOf(team.flag("opened")) }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    fun press(to: Boolean?) {
        busy = true
        scope.launch {
            failure = change(to)
            busy = false
            if (failure == null) close()
        }
    }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        modifier = Modifier.testTag("runner-team-sheet")) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(if (added) team.text("name") else RunnerCopy.teamAddTitle(team.text("name")), style = MaterialTheme.typography.titleLarge)
            Text(card.text("files"))
            if (!opened) Text(card.text("own"), color = Ink.muted)
            Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
                Row(Modifier.fillMaxWidth().toggleable(opened, enabled = !busy, role = Role.Switch) { opened = it }.padding(14.dp).testTag("runner-team-open"),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(card.text("open"), fontWeight = FontWeight.Medium)
                        Text(card.text("openHint"), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                    }
                    Switch(checked = opened, onCheckedChange = null, enabled = !busy)
                }
            }
            Text(card.text("takeBack"), color = Ink.muted)
            failure?.let { Text(it, Modifier.testTag("runner-team-failure"), color = Ink.red) }
            Column {
                Button({ press(opened) }, Modifier.fillMaxWidth().testTag("runner-team-confirm"), enabled = !busy && !(added && opened == team.flag("opened"))) {
                    Text(if (added) RunnerCopy.TEAM_SAVE else RunnerCopy.TEAM_ADD)
                }
                if (added) TextButton({ press(null) }, Modifier.fillMaxWidth().testTag("runner-team-take-back"), enabled = !busy) {
                    Text(RunnerCopy.TEAM_TAKE_BACK, color = Ink.red)
                }
            }
        }
    }
}
