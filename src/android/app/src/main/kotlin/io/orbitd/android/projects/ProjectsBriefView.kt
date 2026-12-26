@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package io.orbitd.android.projects

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.cards.ProjectsBrief
import io.orbitd.android.core.cards.ProjectsBrief.Group
import io.orbitd.android.core.cards.ProjectsBrief.Kind
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.LocalOrbitColors

/**
 * The Brief (contract §13, board docs/mocks/projects-brief/board.png): what waits on the owner, as rows of equal weight in two groups,
 * then one line for the rest and one closing line. Every word comes from [ProjectsBrief.view]; this only lays it out. A row's press
 * opens the review surface it names ([open]); nothing here approves anything, and there is no batch action.
 */
@Composable
internal fun ProjectsBriefPage(input: ProjectsBrief.Input, open: (ProjectsBrief.Target, ProjectsBrief.Row) -> Unit, rest: (ProjectsBriefData.RestFilter) -> Unit,
    retry: () -> Unit, retrying: Boolean, modifier: Modifier = Modifier) {
    val l10n = LocalOrbitL10n.current
    val view = remember(input, l10n.language) { ProjectsBrief.view(input, l10n) }
    // The many state's chip, and what "Show all" and "+N more" opened in place; all of it is the reader's, not the read's.
    var chip by rememberSaveable { mutableStateOf<String?>(null) }
    var shownGroups by rememberSaveable { mutableStateOf(setOf<String>()) }
    var shownProjects by rememberSaveable { mutableStateOf(setOf<String>()) }
    val kind = chip?.let { name -> Kind.entries.firstOrNull { it.name == name } }
        ?.takeIf { selected -> view.chips?.any { it.kind == selected } == true }
    // A chip narrows the groups to one kind: the same rule over that kind's items alone.
    val drawn = remember(input, kind) {
        if (kind == null) input else input.copy(projects = input.projects.map { p -> p.copy(items = p.items.filter { it.kind == kind }) })
    }
    val groups = remember(drawn, l10n.language) { ProjectsBrief.view(drawn, l10n).groups }
    val warning = LocalOrbitColors.current.needsYou
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    // Refresh failed: what was last true stays on the page, dimmed under the warning bar, and its buttons still work.
    val stale = if (view.banner != null) Modifier.alpha(STALE_ALPHA) else Modifier
    val list = rememberLazyListState()
    // The list holds its first visible keyed item in place, so a banner inserted above it would land off screen: a reader at the top
    // is kept at the top, and one who has scrolled down keeps their place.
    DisposableEffect(view.banner != null) {
        if (view.banner != null && list.firstVisibleItemIndex == 0 && list.firstVisibleItemScrollOffset == 0) list.requestScrollToItem(0)
        onDispose {}
    }
    BoxWithConstraints(modifier.fillMaxSize()) {
        val wide = maxWidth >= 600.dp
        LazyColumn(Modifier.fillMaxSize().testTag("projects-brief"), list, contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp)) {
            view.banner?.let { banner -> item(key = "banner") {
                Row(Modifier.fillMaxWidth().padding(bottom = 10.dp).background(warning.copy(alpha = 0.12f), RoundedCornerShape(8.dp))
                    .padding(start = 12.dp, end = 4.dp).testTag("brief-banner"), verticalAlignment = Alignment.CenterVertically) {
                    Text("⚠ ${banner.text}", Modifier.weight(1f).padding(vertical = 10.dp), style = MaterialTheme.typography.labelLarge, color = warning)
                    TextButton(onClick = retry, enabled = !retrying, modifier = Modifier.testTag("brief-retry")) { Text(banner.action, color = warning) }
                }
            } }
            item(key = "headline") {
                Column(stale.fillMaxWidth().padding(bottom = 6.dp)) {
                    Text(view.headline, Modifier.testTag("brief-headline").semantics { heading() }, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold,
                        color = if (view.state == ProjectsBrief.State.ZERO) MaterialTheme.colorScheme.onSurface else warning)
                    view.subline?.let { Text(it, Modifier.testTag("brief-subline"), style = MaterialTheme.typography.titleLarge,
                        fontWeight = if (view.state == ProjectsBrief.State.ZERO) FontWeight.Normal else FontWeight.Bold) }
                }
            }
            view.chips?.let { chips -> item(key = "chips") {
                FlowRow(stale.fillMaxWidth().padding(bottom = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    chips.forEach { c ->
                        FilterChip(selected = kind == c.kind, onClick = {
                            chip = c.kind?.name
                            shownGroups = emptySet()
                            shownProjects = emptySet()
                        }, label = { Text(c.label) },
                            modifier = Modifier.testTag("brief-chip:${c.kind?.name ?: "ALL"}"))
                    }
                }
            } }
            view.groups.forEach { full ->
                val group = groups.firstOrNull { it.group == full.group } ?: return@forEach
                val showsAll = full.group.name in shownGroups
                val cut = !showsAll && group.showAll != null
                item(key = "group:${group.group.name}") {
                    Row(stale.fillMaxWidth().padding(top = 14.dp, bottom = 6.dp).testTag("brief-group:${group.group.name}"),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(group.title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                        Text("${group.count}", Modifier.background(muted.copy(alpha = 0.15f), RoundedCornerShape(50)).padding(horizontal = 6.dp, vertical = 1.dp),
                            style = MaterialTheme.typography.labelSmall, color = muted)
                        if (wide || cut) {
                            Text(if (cut) ProjectsBrief.firstShown(l10n) else ProjectsBrief.groupNote(group.group, l10n), Modifier.weight(1f).testTag("brief-group-note:${group.group.name}"),
                                style = MaterialTheme.typography.labelSmall, color = muted)
                        }
                    }
                    HorizontalDivider(stale)
                }
                val rows = if (showsAll) ProjectsBrief.rowsUncapped(drawn.projects, group.group, drawn.now, l10n)
                    else group.rows.flatMap { row ->
                        if (row.more != null && "${group.group.name}:${row.projectId}" in shownProjects)
                            ProjectsBrief.rowsUncapped(drawn.projects.filter { it.id == row.projectId }, group.group, drawn.now, l10n)
                        else listOf(row)
                    }
                items(rows, key = { "row:${group.group.name}:${it.itemId}" }) { row ->
                    BriefRow(row, wide, stale, open) { shownProjects = shownProjects + "${group.group.name}:${row.projectId}" }
                }
                if (group.showAll != null && !showsAll) item(key = "show-all:${group.group.name}") {
                    TextButton(onClick = { shownGroups = shownGroups + group.group.name }, modifier = stale.testTag("brief-show-all:${group.group.name}"),
                        contentPadding = PaddingValues(horizontal = 0.dp)) { Text(group.showAll!!) }
                }
            }
            view.rest?.let { line -> item(key = "rest") {
                Column {
                    if (view.groups.isNotEmpty()) Spacer(Modifier.height(12.dp))
                    HorizontalDivider()
                    Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        line.movedToday?.let { TextButton(onClick = { rest(ProjectsBriefData.RestFilter.MOVED_TODAY) }, Modifier.testTag("brief-rest-moved"),
                            contentPadding = PaddingValues(horizontal = 0.dp)) { Text(it) } }
                        line.quiet?.let { TextButton(onClick = { rest(ProjectsBriefData.RestFilter.QUIET) }, Modifier.testTag("brief-rest-quiet"),
                            contentPadding = PaddingValues(horizontal = 0.dp)) { Text(it) } }
                    }
                }
            } }
            item(key = "closing") {
                Column {
                    if (view.rest == null) { Spacer(Modifier.height(12.dp)); HorizontalDivider() }
                    Row(Modifier.fillMaxWidth().padding(top = 8.dp).testTag("brief-closing"), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text(view.closing, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = muted)
                        Text(view.checked, Modifier.testTag("brief-checked"), style = MaterialTheme.typography.labelSmall, color = muted)
                    }
                }
            }
        }
    }
}

/** The board's strength for what a failed refresh left on the page. */
private const val STALE_ALPHA = 0.7f

/** The kind label's colour, as the board draws it: what is stuck or landed unconfirmed reads red, a start blue, the rest amber. */
@Composable
private fun kindInk(kind: Kind): Color = when (kind) {
    Kind.BLOCKER, Kind.ESCALATED, Kind.FUSE_PAUSED, Kind.LANDED_WITHOUT_CONFIRMATION -> MaterialTheme.colorScheme.error
    Kind.START_REQUEST -> MaterialTheme.colorScheme.primary
    else -> LocalOrbitColors.current.needsYou
}

/** One row: the kind, the question, its context and "+N more …", the coordinator door where the kind offers it, and the button.
 * A phone-width row stacks them and draws the shorter button word (contract §13.4). */
@Composable
private fun BriefRow(row: ProjectsBrief.Row, wide: Boolean, stale: Modifier, open: (ProjectsBrief.Target, ProjectsBrief.Row) -> Unit, more: () -> Unit) {
    val tag = "brief-row:${row.itemId}"
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val brand = MaterialTheme.colorScheme.primary
    val context = contextWithSeverity(row, MaterialTheme.colorScheme.error)
    val label = @Composable { m: Modifier -> Text(row.kindLabel, m, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, color = kindInk(row.kind)) }
    val words = @Composable { m: Modifier ->
        Column(m, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(row.question, Modifier.testTag("$tag:question"), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(context, Modifier.testTag("$tag:context"), style = MaterialTheme.typography.labelMedium, color = muted)
                row.more?.let { Text(it, Modifier.clickable(role = Role.Button, onClick = more).testTag("brief-more:${row.projectId}"),
                    style = MaterialTheme.typography.labelMedium, color = brand) }
            }
        }
    }
    val secondary = @Composable {
        if (row.secondary != null && row.secondaryTarget != null) TextButton(onClick = { open(row.secondaryTarget!!, row) }, Modifier.testTag("$tag:secondary"),
            contentPadding = PaddingValues(horizontal = 8.dp)) { Text(row.secondary!!, style = MaterialTheme.typography.labelMedium, color = muted) }
    }
    val button = @Composable {
        OutlinedButton(onClick = { open(row.target, row) }, Modifier.testTag("$tag:button"),
            colors = ButtonDefaults.outlinedButtonColors(containerColor = brand.copy(alpha = 0.12f), contentColor = brand),
            border = BorderStroke(1.dp, brand.copy(alpha = 0.45f)), contentPadding = PaddingValues(horizontal = 12.dp)) {
            Text(if (wide) row.button else row.buttonCompact, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
        }
    }
    if (wide) Row(stale.fillMaxWidth().padding(vertical = 10.dp).testTag(tag), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        label(Modifier.width(92.dp))
        words(Modifier.weight(1f))
        secondary()
        button()
    } else Column(stale.fillMaxWidth().padding(vertical = 10.dp).testTag(tag), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        label(Modifier)
        words(Modifier.fillMaxWidth())
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.End)) {
            secondary()
            button()
        }
    }
    HorizontalDivider(stale)
}

/** The context line with a blocker's severity word in [red], as the board and the web draw it. */
private fun contextWithSeverity(row: ProjectsBrief.Row, red: Color): AnnotatedString {
    val at = row.severity?.let { row.context.lastIndexOf(it) } ?: -1
    return if (at < 0) AnnotatedString(row.context)
        else AnnotatedString(row.context, listOf(AnnotatedString.Range(SpanStyle(color = red), at, at + row.severity!!.length)))
}
