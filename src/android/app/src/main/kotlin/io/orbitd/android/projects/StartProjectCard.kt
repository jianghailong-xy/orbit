package io.orbitd.android.projects

import io.orbitd.android.management.LocalTranslation
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.foundation.focusable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.cards.CardPreviewView
import io.orbitd.android.core.cards.*
import io.orbitd.android.translation.CardTranslationFoot
import io.orbitd.android.ui.LocalOrbitColors
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import java.time.Instant

// "Start this project?" — the one review the owner starts a project on (docs/design/start-card-system.md; ApprovalCards.swift
// `StartProjectCard`, web's `StartProjectCard`). Every way in opens the same full-screen sheet: the conversation's preview
// (`StartPreview`), the project page's Start… and the sessions page's Review and start. Inside it, no framed card: one heading with
// FROM ORBIT, then zone A (who asked) pinned under it, zone B (the coordinator's words, Done when, How it runs) and zone C (the plan)
// in one column — or, on a sheet 1100 dp or wider, C on the left and B on the right, each scrolling on its own — and the footer
// pinned at the bottom: the stale reason, [Chat about this] [Start the project], and the line that says what Start does. Every word
// is `StartProjectCopy` / `RunSettings`.

/** One criterion a press confirms. */
data class StartCriterion(val ordinal: Int, val text: String)

/** The review, drawn from what it is given, filling the sheet it is in — its layout chosen by that sheet's own width. A review nobody
 * asked for (`asked` false) quotes nobody and offers no Chat about this; a request that no longer stands says why above the buttons,
 * with Start dead. [graph] is the dependency graph [plan] was read off, drawn by the plan rule ([StartProjectCopy.planOutcome]).
 * [recorded] draws it as the record a start from the review made of it: dimmed, no heading or footer (the record's sheet has its
 * own), the settings [draft] holds as one line, and nothing that says what pressing Start would do. [close] is the heading's Close. */
@Composable
internal fun StartProjectCard(
    projectId: String, projectTitle: String, asked: Boolean, askedAgo: String?, request: StartProjectCopy.Request,
    criteria: List<StartCriterion>, plan: StartProjectCopy.PlanView, hasCoordinator: Boolean, escalationSeconds: Int,
    draft: StartProjectCopy.Draft, onDraft: (StartProjectCopy.Draft) -> Unit, standing: StartProjectCopy.Standing,
    enabled: Boolean, starting: Boolean, error: String?, tag: String, startTag: String,
    onStart: () -> Unit, onViewTasks: () -> Unit, onChatAbout: (() -> Unit)? = null, chatEnabled: Boolean = true,
    branches: ProjectMainBranch.Branches? = null, lastChoice: ProjectMainBranch.LastChoice? = null, graph: DependencyGraph? = null,
    recorded: Boolean = false, close: (() -> Unit)? = null, closeTag: String = "$tag-close", modifier: Modifier = Modifier,
    /** The coordinator's words in the owner's language (Settings › Translation): the card's "Translated · Show original" foot. */
    translationFoot: (@Composable () -> Unit)? = null,
) {
    val editable = enabled && standing == StartProjectCopy.Standing.LIVE && !starting
    val startEnabled = enabled && !starting && standing == StartProjectCopy.Standing.LIVE && draft.complete
    val focus = remember { FocusRequester() }
    // Enter starts the project while the review is open, and only here (section 6); a field that takes Enter itself keeps it.
    if (!recorded) LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    BoxWithConstraints(modifier.fillMaxSize().testTag(tag).alpha(if (recorded) 0.6f else 1f)
        .then(if (recorded) Modifier else Modifier.focusRequester(focus).focusable().onKeyEvent { event ->
            val enter = event.key == Key.Enter || event.key == Key.NumPadEnter
            if (enter && event.type == KeyEventType.KeyUp && startEnabled) { onStart(); true } else enter && startEnabled
        })) {
        val layout = StartProjectCopy.reviewLayout(maxWidth.value.toDouble())
        val wide = layout == StartProjectCopy.ReviewLayout.WIDE
        // The plan area: its column less the column's padding.
        val planWidth = (if (wide) StartProjectCopy.reviewPlanColumn else maxWidth.value.toDouble()) - 2 * StartReviewPadding.value
        Column(Modifier.fillMaxSize()) {
            if (!recorded) StartReviewTitleBar(close, closeTag, closeEnabled = !starting)
            // Zone A: what is to start, and who asked when.
            Column(Modifier.fillMaxWidth().padding(horizontal = StartReviewPadding, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(projectTitle, Modifier.testTag("$tag-project"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text(if (asked) StartProjectCopy.askedLine(askedAgo) else StartProjectCopy.nobodyAskedLine(hasCoordinator), Modifier.testTag("$tag-asked"),
                    style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (wide) HorizontalDivider()
            val decision: @Composable ColumnScope.() -> Unit = {
                StartDecision(projectId, asked, request, criteria, plan, hasCoordinator, escalationSeconds, draft, onDraft, editable, recorded, tag,
                    branches, lastChoice, translationFoot)
            }
            val outcome = remember(graph, planWidth, layout) { StartProjectCopy.planOutcome(graph, planWidth, layout) }
            Box(Modifier.weight(1f).fillMaxWidth().testTag("$tag-layout:${layout.name.lowercase()}")) {
                if (wide) Row(Modifier.fillMaxSize()) {
                    // C on the left, exactly the plan column wide; B takes the rest. Each scrolls on its own, the pannable graph not at all.
                    val pannable = outcome is StartProjectCopy.PlanOutcome.Pannable
                    Column(Modifier.width(StartProjectCopy.reviewPlanColumn.dp).fillMaxHeight().testTag("$tag-plan-column")
                        .then(if (pannable) Modifier else Modifier.verticalScroll(rememberScrollState()))
                        .padding(StartReviewPadding), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        StartPlan(outcome, plan, graph, starting, tag, onViewTasks, fill = pannable)
                    }
                    VerticalDivider()
                    Column(Modifier.weight(1f).fillMaxHeight().verticalScroll(rememberScrollState()).padding(StartReviewPadding).testTag("$tag-decision-column"),
                        verticalArrangement = Arrangement.spacedBy(10.dp), content = decision)
                } else Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = StartReviewPadding).padding(bottom = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    decision()
                    StartPlan(outcome, plan, graph, starting, tag, onViewTasks, fill = false)
                }
            }
            // A record's press is made: no Start, no Chat about this, nothing about what pressing would do.
            val footerCaption = if (draft.landingPolicy != null) {
                StartLandingPolicy.barCaption(!hasCoordinator, plan.startsNow, criteria.size, StartProjectCopy.shortSeal(request.criteriaDigest))
            } else {
                StartProjectCopy.barCaption(!hasCoordinator, plan.startsNow, criteria.size, StartProjectCopy.shortSeal(request.criteriaDigest))
            }
            if (!recorded) StartReviewFooter(layout, standing, error, startEnabled, onStart, onChatAbout, chatEnabled && criteria.isNotEmpty(), tag, startTag,
                footerCaption)
        }
    }
}

/** The review's padding at its sides. */
private val StartReviewPadding = 16.dp

/** The review's one heading: its title with FROM ORBIT beside it, and Close — a phone sheet's word for it (section 1.2). */
@Composable
internal fun StartReviewTitleBar(close: (() -> Unit)?, closeTag: String, closeEnabled: Boolean = true) {
    val accent = MaterialTheme.colorScheme.primary
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = StartReviewPadding, end = 4.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(StartProjectCopy.title, Modifier.testTag("start-review-title"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        Text(StartProjectCopy.fromOrbit, Modifier.border(1.dp, accent.copy(alpha = 0.5f), RoundedCornerShape(4.dp)).padding(horizontal = 5.dp, vertical = 1.dp)
            .testTag("start-review-badge"), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, color = accent, letterSpacing = 0.6.sp)
        Spacer(Modifier.weight(1f))
        close?.let { TextButton(onClick = it, enabled = closeEnabled, modifier = Modifier.testTag(closeTag)) { Text(CardPreviews.close) } }
    }
    HorizontalDivider()
}

/** The full-screen sheet every way into the review opens (section 8): as wide as the window, so a tablet in landscape reaches the
 * wide layout; it cannot be put away while [dismissible] is false (a start in flight). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun StartReviewSheet(tag: String, dismissible: Boolean, close: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val canDismiss by rememberUpdatedState(dismissible)
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { it != SheetValue.Hidden || canDismiss })
    ModalBottomSheet(onDismissRequest = { if (canDismiss) close() }, sheetState = state, sheetMaxWidth = Dp.Unspecified, dragHandle = null,
        properties = ModalBottomSheetProperties(shouldDismissOnBackPress = dismissible, shouldDismissOnClickOutside = dismissible)) {
        Column(Modifier.fillMaxWidth().fillMaxHeight().imePadding().testTag(tag), content = content)
    }
}

/** The footer, pinned under the content: the stale reason (or a refusal) left-aligned above the buttons, the buttons in one order —
 * secondary left, primary right, side by side and equal on a phone, right-aligned at their own width with ⏎ wider — and the line
 * that says what Start does. */
@Composable
private fun StartReviewFooter(layout: StartProjectCopy.ReviewLayout, standing: StartProjectCopy.Standing, error: String?, startEnabled: Boolean,
    onStart: () -> Unit, onChatAbout: (() -> Unit)?, chatEnabled: Boolean, tag: String, startTag: String, caption: String) {
    val compact = layout == StartProjectCopy.ReviewLayout.COMPACT
    HorizontalDivider()
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainerLow).navigationBarsPadding()
        .padding(horizontal = StartReviewPadding, vertical = 10.dp).testTag("$tag-footer"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        StartProjectCopy.staleExplanation(standing)?.let {
            Text(it, Modifier.fillMaxWidth().testTag("$tag-stale"), style = MaterialTheme.typography.labelMedium, color = LocalOrbitColors.current.needsYou)
        }
        error?.let { Text(it, Modifier.fillMaxWidth().testTag("$tag-error"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, if (compact) Alignment.Start else Alignment.End)) {
            val stretch = if (compact) Modifier.weight(1f) else Modifier
            onChatAbout?.let { chat ->
                OutlinedButton(onClick = chat, stretch.heightIn(min = 44.dp).testTag("$tag-chat"), enabled = chatEnabled) { Text(CardVerb.CHAT.label, maxLines = 1) }
            }
            Button(onClick = onStart, stretch.heightIn(min = 44.dp).testTag(startTag), enabled = startEnabled) {
                Text(StartProjectCopy.action, maxLines = 1)
                if (!compact) Text("  ${StartProjectCopy.enterHint}", Modifier.alpha(0.7f).clearAndSetSemantics {})
            }
        }
        Text(caption, Modifier.fillMaxWidth().testTag("$tag-caption"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.End)
    }
}

/** Zone B: the coordinator's own words, what done is, and how it runs. */
@Composable
private fun ColumnScope.StartDecision(projectId: String, asked: Boolean, request: StartProjectCopy.Request, criteria: List<StartCriterion>,
    plan: StartProjectCopy.PlanView, hasCoordinator: Boolean, escalationSeconds: Int, draft: StartProjectCopy.Draft,
    onDraft: (StartProjectCopy.Draft) -> Unit, editable: Boolean, recorded: Boolean, tag: String, branches: ProjectMainBranch.Branches?,
    lastChoice: ProjectMainBranch.LastChoice?, translationFoot: (@Composable () -> Unit)?) {
    var criteriaOpen by remember { mutableStateOf(false) }
    var whyOpen by remember { mutableStateOf(false) }
    // Whether the clamps hide anything, as each text's own layout says (iOS `ClampedText`): More and Read all are drawn only while
    // they do, or once opened — a toggle for words already shown in full would open nothing. `didOverflowHeight` is the vertical
    // half of `hasVisualOverflow`: its width half also flags a line laid out at exactly its own width, which hides nothing.
    var whyCut by remember(request.why) { mutableStateOf(false) }
    var cutCriteria by remember(criteria) { mutableStateOf(emptySet<Int>()) }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val accent = MaterialTheme.colorScheme.primary
    if (asked && request.why.isNotEmpty()) {
        StartCardHead(StartProjectCopy.coordinator)
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f), RoundedCornerShape(8.dp)).padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(request.why, Modifier.testTag("$tag-why-text"), style = MaterialTheme.typography.bodySmall, maxLines = if (whyOpen) Int.MAX_VALUE else 3,
                overflow = TextOverflow.Ellipsis, onTextLayout = { whyCut = it.didOverflowHeight })
            if (whyOpen || whyCut) Text(if (whyOpen) StartProjectCopy.less else StartProjectCopy.more,
                Modifier.clickable(role = Role.Button) { whyOpen = !whyOpen }.testTag("$tag-why"), style = MaterialTheme.typography.labelMedium, color = accent)
            translationFoot?.invoke()
        }
    }

    // What done is: the criteria a press confirms, open, each clamped to two lines until the toggle — which is there while a clamp
    // hides anything: a folded list is an invitation to sign unread.
    StartCardHead(StartProjectCopy.doneWhenHead(criteria.size))
    criteria.forEachIndexed { index, item -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("${item.ordinal}", Modifier.widthIn(min = 14.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.labelMedium, color = muted,
            textAlign = TextAlign.End)
        Text(item.text, Modifier.weight(1f).testTag("$tag-criterion:$index"), maxLines = if (criteriaOpen) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis,
            onTextLayout = { layout -> cutCriteria = if (layout.didOverflowHeight) cutCriteria + index else cutCriteria - index })
    } }
    if (criteriaOpen || cutCriteria.isNotEmpty()) Text(if (criteriaOpen) StartProjectCopy.showLess else StartProjectCopy.readAll(criteria.size),
        Modifier.clickable(role = Role.Button) { criteriaOpen = !criteriaOpen }.testTag("$tag-criteria"), style = MaterialTheme.typography.labelMedium, color = accent)
    if (!recorded) Text(StartProjectCopy.explanation(criteria.size), style = MaterialTheme.typography.labelMedium, color = muted)

    // How much is delegated: one row per setting, each opening its editor where it is. A record says what it started with, in one line.
    StartCardHead(StartProjectCopy.howItRuns)
    if (recorded) StartCardPanel {
        Text(StartProjectCopy.settingsLine(draft, StartProjectCopy.branch(request.settings.projectBranchName, request.defaultProjectBranchName, projectId)),
            Modifier.padding(12.dp).testTag("$tag-settings"), style = MaterialTheme.typography.bodySmall, color = muted)
    } else {
        if (draft.landingPolicy != null) {
            StartLandingPolicySettings(draft.landingPolicy, plan, hasCoordinator, draft, onDraft, editable, tag, branches, lastChoice)
        } else {
            StartSettings(projectId, request, plan, hasCoordinator, escalationSeconds, draft, onDraft, editable, tag, branches, lastChoice)
        }
        Text(StartProjectCopy.howItRunsNote(asked), Modifier.testTag("$tag-note"),
            style = MaterialTheme.typography.labelMedium, color = muted)
    }
}

/** How it runs (section 5): one row per setting — its name, its value and › — and a press opens that setting's editor where the row
 * is, one at a time; hints live in the editors only. The first says what the coordinator does, with what it leaves the owner under it
 * (board docs/mocks/all-projects-automatic ③: no switch, every project is Automatic). */
@Composable
private fun StartSettings(projectId: String, request: StartProjectCopy.Request, plan: StartProjectCopy.PlanView, hasCoordinator: Boolean,
    escalationSeconds: Int, draft: StartProjectCopy.Draft, onDraft: (StartProjectCopy.Draft) -> Unit, editable: Boolean, tag: String,
    branches: ProjectMainBranch.Branches?, lastChoice: ProjectMainBranch.LastChoice?) {
    var open by rememberSaveable { mutableStateOf<String?>(null) }
    val main = draft.main
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    StartCardPanel {
        StartProjectCopy.settingRows(draft).forEachIndexed { index, row ->
            if (index > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.18f))
            when (row) {
                StartProjectCopy.SettingRow.COORDINATOR -> Column(Modifier.padding(12.dp).testTag("$tag-coordinator"),
                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    // Who decides what, for the line and check chosen; the coordinator a start opens; what still comes to the owner.
                    Text(if (draft.agentPushes) RunSettings.automaticSaysAgentPush(main) else RunSettings.automaticSays(draft.line, draft.hasMergeCheck, main),
                        Modifier.testTag("$tag-says"), style = MaterialTheme.typography.bodySmall, color = muted)
                    if (!hasCoordinator) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("✦", Modifier.clearAndSetSemantics {}, style = MaterialTheme.typography.bodySmall, color = muted)
                        Text(StartProjectCopy.opensCoordinator, Modifier.testTag("$tag-opens"), style = MaterialTheme.typography.bodySmall, color = muted)
                    }
                    ComesToYou(StartProjectCopy.comesToYou(draft.line, plan.ownerConfirmed, escalationSeconds, main,
                        RunSettings.delivery(draft.line, draft.deliveryMode)), tag)
                }
                StartProjectCopy.SettingRow.NO_LINE -> NoLineRow(tag)
                else -> {
                    val (name, value) = StartProjectCopy.settingRow(row, draft) ?: return@forEachIndexed
                    val key = row.name
                    val rowTag = "$tag-${rowTags.getValue(row)}"
                    SettingRowView(name, value, open == key, editable, rowTag, monospace = row == StartProjectCopy.SettingRow.MAIN_BRANCH,
                        valueTag = if (row == StartProjectCopy.SettingRow.AT_MOST) "$tag-at-most" else "$rowTag-value",
                        toggle = { open = if (open == key) null else key }) {
                        when (row) {
                            StartProjectCopy.SettingRow.LINE -> Choices(listOf(
                                Triple("PROJECT_BRANCH", RunSettings.lineProjectBranch,
                                    "${StartProjectCopy.branch(request.settings.projectBranchName, request.defaultProjectBranchName, projectId)} — ${RunSettings.lineProjectBranchHint}"),
                                Triple("MAIN", RunSettings.lineMain(main), RunSettings.lineMainHint(main))), draft.line, editable, "$tag-line") { value ->
                                // Off a main line the agent cannot push, so the delivery goes back to Orbit's.
                                open = null
                                onDraft(draft.copy(line = value, deliveryMode = if (value != "MAIN" && draft.deliveryMode != null) "PLATFORM" else draft.deliveryMode))
                            }
                            StartProjectCopy.SettingRow.DELIVERY -> Choices(listOf(
                                Triple("PLATFORM", RunSettings.deliveryPlatform, RunSettings.deliveryPlatformHint(main)),
                                Triple("AGENT_PUSH", RunSettings.deliveryAgentPush, RunSettings.deliveryAgentPushHint(main))),
                                RunSettings.delivery(draft.line, draft.deliveryMode), editable, "$tag-delivery") { value ->
                                open = null; onDraft(draft.copy(deliveryMode = value))
                            }
                            StartProjectCopy.SettingRow.MAIN_BRANCH -> {
                                MainBranchChoices(main, branches, lastChoice?.branch, "$tag-main-branch-picker", inline = true, enabled = editable) {
                                    open = null; onDraft(draft.copy(upstream = it))
                                }
                                if (lastChoice != null && main == lastChoice.branch) Hint(RunSettings.lastChoiceFor(lastChoice.repository), "$tag-main-branch-last")
                            }
                            StartProjectCopy.SettingRow.LANDING_CHECK -> if (draft.line == "MAIN") Hint(LandingCheckCopy.main) else {
                                OutlinedTextField(draft.landingCheckCommand, { onDraft(draft.copy(landingCheckCommand = it)) }, Modifier.fillMaxWidth()
                                    .testTag("$tag-landing-check-command"), enabled = editable, placeholder = { Text(LandingCheckCopy.commandPlaceholder) },
                                    label = { Text(LandingCheckCopy.command) }, textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace),
                                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false))
                                Hint(LandingCheckCopy.hint)
                                if (draft.landingCheckCommand.isBlank()) Hint(LandingCheckCopy.inheritedCommand(draft.mergeCheckCommand.takeIf { it.isNotBlank() }))
                                OutlinedTextField(draft.landingCheckTimeoutSeconds?.toString().orEmpty(),
                                    { if (it.isEmpty() || (it.toIntOrNull() ?: 0) > 0) onDraft(draft.copy(landingCheckTimeoutSeconds = it.toIntOrNull())) },
                                    Modifier.fillMaxWidth().testTag("$tag-landing-check-timeout"), enabled = editable,
                                    placeholder = { Text(LandingCheckCopy.timeoutPlaceholder) }, label = { Text(LandingCheckCopy.timeout) }, singleLine = true,
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                                Hint(LandingCheckCopy.timeoutHint)
                                if (draft.landingCheckTimeoutSeconds == null) Hint(LandingCheckCopy.inheritedTimeout(draft.mergeCheckTimeoutSeconds))
                            }
                            StartProjectCopy.SettingRow.MERGE_CHECK -> {
                                OutlinedTextField(draft.mergeCheckCommand, { onDraft(draft.copy(mergeCheckCommand = it)) }, Modifier.fillMaxWidth()
                                    .testTag("$tag-merge-check-command"), enabled = editable, placeholder = { Text(RunSettings.mergeCheckPlaceholder) },
                                    textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace),
                                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false))
                                Hint(if (draft.agentPushes) RunSettings.mergeCheckHintAgentPush(main) else RunSettings.mergeCheckHint(main))
                                if (!draft.hasMergeCheck) Hint(RunSettings.mergeCheckNoneSays)
                                OutlinedTextField(draft.mergeCheckTimeoutSeconds?.toString().orEmpty(),
                                    { if (it.isEmpty() || (it.toIntOrNull() ?: 0) > 0) onDraft(draft.copy(mergeCheckTimeoutSeconds = it.toIntOrNull())) },
                                    Modifier.fillMaxWidth().testTag("$tag-merge-check-timeout"), enabled = editable,
                                    placeholder = { Text(RunSettings.mergeCheckTimeoutPlaceholder) }, label = { Text(RunSettings.mergeCheckTimeout) }, singleLine = true,
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                                Hint(RunSettings.mergeCheckTimeoutHint)
                            }
                            StartProjectCopy.SettingRow.AT_MOST -> Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("${draft.maxConcurrentTasks} ${RunSettings.tasksAtATime(draft.maxConcurrentTasks)}", Modifier.weight(1f), color = muted)
                                Stepper(draft.maxConcurrentTasks, 1..StartProjectCopy.maxConcurrentTasks, editable, "$tag-at-most") { onDraft(draft.copy(maxConcurrentTasks = it)) }
                            }
                            else -> Unit
                        }
                    }
                }
            }
        }
    }
}

/** Each row's tag after the card's: what a test and the device journeys press. */
private val rowTags = mapOf(StartProjectCopy.SettingRow.LINE to "line", StartProjectCopy.SettingRow.DELIVERY to "delivery",
    StartProjectCopy.SettingRow.MAIN_BRANCH to "main-branch", StartProjectCopy.SettingRow.LANDING_CHECK to "landing-check",
    StartProjectCopy.SettingRow.MERGE_CHECK to "merge-check", StartProjectCopy.SettingRow.AT_MOST to "at-most-row")

/** One setting: its name at the left, its value and › at the right — ⌄ while its editor is open under it, where the row is. */
@Composable
private fun SettingRowView(name: String, value: String, open: Boolean, enabled: Boolean, tag: String, valueTag: String, monospace: Boolean = false,
    toggle: () -> Unit, editor: @Composable ColumnScope.() -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().then(if (open) Modifier.background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f)) else Modifier)) {
        Row(Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = toggle).testTag(tag).heightIn(min = 48.dp)
            .padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(name)
            // The value takes the rest of the row, right-aligned: cut only when the row truly has no room for it.
            Text(value, Modifier.weight(1f).testTag(valueTag), color = muted, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.End,
                fontFamily = if (monospace) FontFamily.Monospace else null)
            Text(StartProjectCopy.rowChevron(open), Modifier.clearAndSetSemantics {}, color = muted)
        }
        if (open) Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 12.dp).testTag("$tag-editor"),
            verticalArrangement = Arrangement.spacedBy(6.dp), content = editor)
    }
}

/** A setting's options in its open editor, as its menu had them: each with what choosing it means, the chosen one ticked. */
@Composable
private fun Choices(options: List<Triple<String, String, String>>, chosen: String?, enabled: Boolean, tag: String, pick: (String) -> Unit) {
    options.forEach { (value, title, hint) ->
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable(enabled = enabled, role = Role.Button) { pick(value) }
            .padding(vertical = 6.dp, horizontal = 4.dp).testTag("$tag:$value")) {
            Text(if (chosen == value) "✓ $title" else title, fontWeight = if (chosen == value) FontWeight.SemiBold else null)
            Text(hint, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** A hint inside an open editor. */
@Composable
private fun Hint(text: String, tag: String? = null) = Text(text, if (tag == null) Modifier else Modifier.testTag(tag), style = MaterialTheme.typography.labelMedium,
    color = MaterialTheme.colorScheme.onSurfaceVariant)

/** Zone C (section 4): the plan's head, the graph — fitted whole, the wide column's pannable graph, or one column's fixed-height
 * preview — or the levels when there is no graph to draw, then View tasks ›. [fill] gives the pannable graph the column's height. */
@Composable
private fun ColumnScope.StartPlan(outcome: StartProjectCopy.PlanOutcome, plan: StartProjectCopy.PlanView, graph: DependencyGraph?, starting: Boolean,
    tag: String, onViewTasks: () -> Unit, fill: Boolean) {
    var graphOpen by remember { mutableStateOf(false) }
    val accent = MaterialTheme.colorScheme.primary
    val surface = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f)
    val levels = outcome == StartProjectCopy.PlanOutcome.Levels
    // A task in a drawn picture opens the way View tasks opens the plan's tasks; in the preview, a press anywhere opens the graph.
    val pressTask = { mark: GraphMark -> if (mark.kind == MarkKind.TASK && !starting) onViewTasks() }
    StartCardHead(StartProjectCopy.planHead(plan.count, if (levels) plan.levels?.size ?: 1 else 1))
    when (outcome) {
        is StartProjectCopy.PlanOutcome.Fitted -> Box(Modifier.fillMaxWidth().background(surface, RoundedCornerShape(10.dp)).padding(top = 32.dp, bottom = 8.dp)
            .testTag("$tag-plan-fitted")) {
            PlanGraphCanvas(outcome.graph.layout, outcome.graph.edges, outcome.graph.scale.toFloat(), Modifier.align(Alignment.TopCenter)
                .testTag("$tag-plan-graph"), pressTask)
            OpenGraphControl(Modifier.align(Alignment.TopEnd).offset(y = (-26).dp).padding(end = 6.dp), "$tag-plan-open") { graphOpen = true }
        }
        is StartProjectCopy.PlanOutcome.Preview -> Box(Modifier.fillMaxWidth().height(StartProjectCopy.planPreviewHeight.dp).clip(RoundedCornerShape(10.dp))
            .background(surface).clickable(role = Role.Button, onClickLabel = StartProjectCopy.openGraphLabel) { graphOpen = true }
            .testTag("$tag-plan-preview")) {
            // Not pannable inside: it scrolls with the sheet, and a drag in it would fight the sheet's scroll.
            PlanGraphWindow(outcome.layout, outcome.edges, StartProjectCopy.planGraphReadableScale.toFloat(),
                Offset(outcome.pan.x.toFloat(), outcome.pan.y.toFloat()), Modifier.matchParentSize().testTag("$tag-plan-graph")) { graphOpen = true }
            OpenGraphControl(Modifier.align(Alignment.TopEnd).padding(6.dp), "$tag-plan-open") { graphOpen = true }
            Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(46.dp)
                .background(Brush.verticalGradient(0f to Color.Transparent, 0.7f to MaterialTheme.colorScheme.surfaceVariant)), contentAlignment = Alignment.BottomCenter) {
                Text(StartProjectCopy.openWholeGraph, Modifier.padding(bottom = 8.dp).testTag("$tag-plan-tap"), style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold, color = accent)
            }
        }
        is StartProjectCopy.PlanOutcome.Pannable -> PannablePlanGraph(outcome.layout, outcome.edges, StartProjectCopy.planGraphReadableScale.toFloat(),
            Offset(outcome.pan.x.toFloat(), outcome.pan.y.toFloat()), graph?.let { "${ProjectGraphLayout.summary(it.taskCount, outcome.layout.placements.map { p -> p.mark })} · ${StartProjectCopy.zoomOutForWholePlan}" }.orEmpty(),
            (if (fill) Modifier.weight(1f) else Modifier.height(StartProjectCopy.planPreviewHeight.dp)).fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(surface)
                .testTag("$tag-plan-pannable"), "$tag-plan", open = { graphOpen = true }, press = pressTask)
        StartProjectCopy.PlanOutcome.Levels -> plan.levels?.forEachIndexed { at, level -> PlanLevel(at + 1, level, tag) }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        // Not while the start is out: leaving then would lose the server's answer to it.
        Text(StartProjectCopy.viewTasks, Modifier.clickable(enabled = !starting, role = Role.Button, onClick = onViewTasks).testTag("$tag-view-tasks"),
            style = MaterialTheme.typography.bodySmall, color = accent)
        if (levels && graph != null) Text("${StartProjectCopy.taskGraph} ${StartProjectCopy.openGraph}", Modifier.clickable(role = Role.Button) { graphOpen = true }
            .testTag("$tag-task-graph"), style = MaterialTheme.typography.bodySmall, color = accent)
    }
    if (graphOpen && graph != null) {
        var expanded by remember { mutableStateOf(emptySet<String>()) }
        val (marks, edges) = remember(graph, expanded) { ProjectGraphLayout.prepare(graph, expanded) }
        TaskGraphFullScreen(marks, edges, close = { graphOpen = false }) { mark ->
            if (mark.kind == MarkKind.TASK) { if (!starting) { graphOpen = false; onViewTasks() } }
            else if (ProjectGraphLayout.canOpen(mark)) expanded = expanded + mark.id
        }
    }
}

/** ⤢: the full-screen graph. */
@Composable
internal fun OpenGraphControl(modifier: Modifier, tag: String, open: () -> Unit) =
    Box(modifier.size(28.dp).shadow(1.dp, RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.surface, RoundedCornerShape(6.dp))
        .clickable(role = Role.Button, onClickLabel = StartProjectCopy.openGraphLabel, onClick = open).semantics { contentDescription = StartProjectCopy.openGraphLabel }
        .testTag(tag), contentAlignment = Alignment.Center) {
        Text(StartProjectCopy.openGraph, Modifier.clearAndSetSemantics {}, style = MaterialTheme.typography.labelLarge)
    }

/** The coordinator's request in its conversation (ApprovalCards.swift `StartProjectCardView`): the review its preview opens, drawn
 * from the open `START_REQUEST` the session read carries, its standing re-derived from that read on every render, and pressed at the
 * start door through the card actions (`CardVerb.START`, the request named). A press in flight or taken holds it live while the read
 * catches up, as `RequestedStartProjectSheet` does; a refusal stays on the review in the door's words. [recorded] — what the review's
 * Start was pressed with — draws it as the record that start made of it, with the settings it was pressed with. */
@Composable
fun CoordinatorStartCard(card: InteractionCard, reads: Map<String, JsonElement>, fresh: Boolean, result: CardActionState,
    open: (String) -> Unit, discuss: ((String) -> Unit)?, recorded: CardInput? = null, close: (() -> Unit)? = null, submit: (CardVerb, CardInput) -> Unit) {
    val doc = card.context
    // The coordinator's why in the owner's language (Settings › Translation), flipped whole to its own words by the foot.
    var showOriginal by rememberSaveable(card.key) { mutableStateOf(false) }
    val translated = OwnerCardTranslation.openItem(card.source, LocalTranslation.current.cardLanguage)
    val request = StartProjectCopy.request(if (translated != null && !showOriginal) translated else card.source)
    // The project's repository, the branches its main branch can be chosen from and this account's last choice there: the session
    // read carries them while the project is unstarted, so the card is never drawn on main and then moved. One that failed offers
    // no main branch, and the start keeps the one the project stands on.
    val integration = reads["integration"] as? JsonObject
    // The owner's edits, kept across recreation like the other cards' drafts; until there are any, the request's settings as the
    // reads resolve them.
    var edited by rememberSaveable(card.key, card.binding, stateSaver = draftSaver) { mutableStateOf<StartProjectCopy.Draft?>(null) }
    val draft = recorded?.settings?.let { pressed -> StartProjectCopy.Draft(pressed.line, pressed.maxConcurrentTasks,
        pressed.mergeCheckCommand.orEmpty(), pressed.upstreamRef?.let(RunSettings::mainBranchName), pressed.deliveryMode,
        landingPolicy = pressed.landingPolicy?.let { lp -> LandingPolicyDraft(lp.authority ?: io.orbitd.android.core.landing.LandingAuthorities.ASK_OWNER, lp.policyText, lp.policyText, lp.hardGuardrails.orEmpty()) }) }
        ?: edited ?: request?.let { StartProjectCopy.Draft.of(it.settings, integration) } ?: StartProjectCopy.Draft("PROJECT_BRANCH", 1)
    Column(Modifier.fillMaxSize()) {
        if (request == null) {
            // Nothing left to draw from: said, rather than drawn blank.
            StartReviewTitleBar(close, "${card.key}-close")
            Text(StartProjectCopy.requestGone, Modifier.padding(StartReviewPadding).testTag(card.key), style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            val pressed = result.busy || result.settled
            val standing = if (pressed) StartProjectCopy.Standing.LIVE else StartProjectCopy.standing(card.objectId, request,
                reads["openItems"] as? JsonObject, reads["acceptanceConfirmation"] as? JsonObject, ProjectDoc.started(doc))
            val message = result.message
            val error = when {
                message == null || pressed -> null
                result.uncertain -> message
                else -> "${StartProjectCopy.notRecorded} — $message"
            }
            val graph = (doc["plan"] as? JsonObject)?.let(DependencyGraph::of)
            val criteria = doc.objects("acceptanceCriteriaItems").sortedBy { it.number("ordinal") ?: 0 }
                .map { StartCriterion(it.number("ordinal") ?: 0, it.text("text").orEmpty()) }
            val chat = discuss?.let { hand -> CardDiscussion.context(card)?.let { context -> { hand(context) } } }
            if (result.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            StartProjectCard(card.projectId.orEmpty(), doc.text("title").orEmpty(), asked = true,
                askedAgo = ProjectTime.ago(card.source.text("waitingSince"), Instant.now()), request = request, criteria = criteria,
                plan = StartProjectCopy.planView(graph, ProjectDoc.taskCount(doc)), hasCoordinator = true,
                escalationSeconds = doc.number("exceptionEscalationSeconds") ?: StartProjectCopy.defaultEscalationSeconds,
                draft = draft, onDraft = { edited = it }, standing = standing,
                enabled = fresh && CardVerb.START in card.actions && !result.uncertain && !result.settled, starting = result.busy, error = error,
                tag = card.key, startTag = "${card.key}:${CardVerb.START.name}",
                onStart = { submit(CardVerb.START, CardInput(settings = ProjectStartSettings(draft.line, draft.maxConcurrentTasks,
                    draft.mergeCheckCommand, request.settings.projectBranchName, draft.upstream?.let(RunSettings::mainBranchRef), draft.deliveryMode, draft.landingCheckCommand.takeIf { it.isNotBlank() },
                    draft.landingCheckTimeoutSeconds, draft.mergeCheckTimeoutSeconds, draft.landingPolicy?.toInput(draft.upstream)))) },
                // The tasks the plan names, on the project's page (the browser's link when there is no list to open).
                onViewTasks = { card.projectId?.let { open("orbit-project:$it") } },
                onChatAbout = chat, chatEnabled = fresh && !result.busy,
                branches = ProjectMainBranch.branches(integration), lastChoice = ProjectMainBranch.lastChoice(integration), graph = graph,
                recorded = recorded != null, close = close, closeTag = "card-review:close", modifier = Modifier.weight(1f),
                translationFoot = if (translated != null && recorded == null) ({ CardTranslationFoot(showOriginal, { showOriginal = !showOriginal }) }) else null)
            if (pressed && recorded == null) message?.let { Text(it, Modifier.padding(horizontal = StartReviewPadding, vertical = 6.dp).testTag("card-result"),
                style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }
}

/** The start card as its conversation shows it (section 1.1; iOS `ApprovalReviewLayout`'s compact preview): the heading, "<project> ·
 * N criteria · N tasks" and View details & act, one press that opens the review. A request the reads say no longer stands says why
 * in one line and only opens to be read. */
@Composable
fun StartPreview(card: InteractionCard, reads: Map<String, JsonElement>, onOpen: () -> Unit) {
    val preview = CardPreviews.preview(card) ?: return
    val request = StartProjectCopy.request(card.source)
    val started = ProjectDoc.started(card.context)
    val gone = started != true && (request == null || StartProjectCopy.standing(card.objectId, request, reads["openItems"] as? JsonObject,
        reads["acceptanceConfirmation"] as? JsonObject, started) == StartProjectCopy.Standing.GONE)
    CardPreviewView(card, if (gone) preview.copy(dimmed = true) else preview, reason = if (gone) StartProjectCopy.requestGone else null, mark = "▶",
        onOpen = onOpen)
}

/** An edited draft across recreation; none saved while nothing has been edited. */
private val draftSaver = Saver<StartProjectCopy.Draft?, List<Any?>>(
    save = { draft -> draft?.let { listOf(it.line, it.maxConcurrentTasks, it.mergeCheckCommand, it.upstream, it.deliveryMode,
        it.landingPolicy?.authority, it.landingPolicy?.policyText, it.landingPolicy?.proposedPolicyText, it.landingPolicy?.verifiedWikiCount) } },
    restore = {
        val policy = if (it.size >= 9 && it[5] != null) LandingPolicyDraft(
            authority = it[5] as String,
            policyText = (it[6] as? String).orEmpty(),
            proposedPolicyText = (it[7] as? String).orEmpty(),
            verifiedWikiCount = (it[8] as? Int) ?: 0,
        ) else null
        StartProjectCopy.Draft(it[0] as String?, it[1] as Int, it[2] as String, it[3] as String?, it[4] as String?, landingPolicy = policy)
    })

/** What still comes to the owner once the project starts with these settings, on one tint. */
@Composable
private fun ComesToYou(items: List<StartProjectCopy.ComesToYouItem>, tag: String) {
    val accent = MaterialTheme.colorScheme.primary
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().background(accent.copy(alpha = 0.10f), RoundedCornerShape(8.dp)).padding(horizontal = 10.dp, vertical = 8.dp)
        .testTag("$tag-comes-to-you"), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Text(StartProjectCopy.comesToYou.uppercase(), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = accent)
        items.forEach { item -> Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            Text("•", Modifier.clearAndSetSemantics {}, style = MaterialTheme.typography.bodySmall, color = accent)
            Text(buildAnnotatedString {
                append(item.text)
                item.detail?.let { detail -> withStyle(SpanStyle(color = muted)) { append(" · $detail") } }
            }, style = MaterialTheme.typography.bodySmall)
        } }
    }
}

/** How it runs on a request with no line: the one sentence, on the tint the board gives it, and nothing to press. */
@Composable
private fun NoLineRow(tag: String) = Text(LandingMeasuredCopy.landsWhenATaskCommits, Modifier.fillMaxWidth()
    .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.07f)).padding(horizontal = 12.dp, vertical = 12.dp).testTag("$tag-no-line"))

/** A main branch as a row shows it: the name, monospaced, and the › that opens the picker. */
@Composable
internal fun MainBranchValue(name: String, enabled: Boolean, tag: String, open: () -> Unit) =
    TextButton(onClick = open, enabled = enabled, modifier = Modifier.testTag(tag)) {
        Text(name, fontFamily = FontFamily.Monospace, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(" ›", Modifier.clearAndSetSemantics {})
    }

/** The main branch, picked from the branches the runner reported for the coordination workspace's checkout — the list the session
 * Merge menu offers — or typed when the one wanted is not there (or no runner reported any): reader/WorktreeBar.kt's
 * `MergeTargetPicker`, its field taking a name too. The current one is ticked, the owner's last choice for the repository tagged, a
 * typed name the list does not hold offered as itself, and what the choice decides said under the list (web's `MainBranchSelect`).
 * One picker for the start card and How it runs, so the two cannot offer different branches. */
@Composable
internal fun MainBranchPicker(value: String, branches: ProjectMainBranch.Branches?, remembered: String?, tag: String, close: () -> Unit,
    pick: (String) -> Unit) {
    Dialog(close) { Surface(Modifier.testTag("$tag-picker"), shape = RoundedCornerShape(16.dp)) {
        Column(Modifier.padding(16.dp).heightIn(max = 520.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(RunSettings.mainBranch, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                TextButton(onClick = close, modifier = Modifier.testTag("$tag-picker-cancel")) { Text("Cancel") }
            }
            MainBranchChoices(value, branches, remembered, "$tag-picker", inline = false, pick = pick)
        }
    } }
}

/** The picker's field, its list and what the choice decides: in [MainBranchPicker]'s dialog, or ([inline]) open in place under the
 * start review's Main branch row, its list then part of the review's own scroll. */
@Composable
internal fun ColumnScope.MainBranchChoices(value: String, branches: ProjectMainBranch.Branches?, remembered: String?, tag: String, inline: Boolean,
    enabled: Boolean = true, pick: (String) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val names = (branches?.names.orEmpty() + listOfNotNull(remembered) + value).distinct()
    val typed = query.trim()
    val shown = if (typed.isEmpty()) names else names.filter { it.contains(typed, ignoreCase = true) }
    val offered = typed.takeIf { it.isNotEmpty() && it !in names && RunSettings.isBranchName(it) }
    OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().testTag("$tag-field"), placeholder = { Text(RunSettings.typeABranch) },
        singleLine = true, enabled = enabled, textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false))
    // Whose branches these are — or, with none reported, that the name is typed.
    Text(branches?.let { RunSettings.branchesIn(it.workspaceName) } ?: RunSettings.typeABranch, Modifier.padding(top = 12.dp, bottom = 2.dp)
        .testTag("$tag-head"), style = MaterialTheme.typography.labelMedium, color = muted)
    @Composable fun row(name: String) = Row(Modifier.fillMaxWidth().clickable(enabled = enabled) { pick(name) }.testTag("$tag:$name").padding(vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(name, Modifier.weight(1f, fill = false), fontFamily = FontFamily.Monospace, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            if (name == remembered) Text(RunSettings.lastChosen, style = MaterialTheme.typography.labelSmall, color = muted)
        }
        if (name == value) Text("✓", Modifier.padding(start = 8.dp), color = MaterialTheme.colorScheme.primary)
    }
    @Composable fun use(name: String) = Text(RunSettings.useBranch(name), Modifier.fillMaxWidth().clickable(enabled = enabled) { pick(name) }
        .testTag("$tag-use").padding(vertical = 12.dp), color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
    // In place, the list is part of the review's own scroll: a second scroll inside it would fight the sheet's.
    if (inline) Column {
        shown.forEach { key(it) { row(it) } }
        offered?.let { use(it) }
    } else LazyColumn(Modifier.weight(1f, fill = false)) {
        items(shown, key = { it }) { row(it) }
        offered?.let { name -> item(key = "use") { use(name) } }
    }
    HorizontalDivider()
    Text(RunSettings.mainBranchHint, Modifier.padding(top = 8.dp), style = MaterialTheme.typography.labelMedium, color = muted)
}

/** One level of the plan: its number, then the one task by label with Now / You, or several side by side. */
@Composable
private fun PlanLevel(number: Int, level: List<StartProjectCopy.LevelTask>, tag: String) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.testTag("$tag-level:$number"), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(Modifier.size(20.dp).border(1.dp, muted.copy(alpha = 0.4f), CircleShape), contentAlignment = Alignment.Center) {
            Text("$number", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = muted)
        }
        val only = level.singleOrNull()
        if (only != null) {
            Text(only.label, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
            Text(StartProjectCopy.planTaskRest(only.title, only.label), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, maxLines = 1,
                overflow = TextOverflow.Ellipsis)
            if (only.now) StartPill(StartProjectCopy.now, LocalOrbitColors.current.success)
            if (only.you) StartPill(StartProjectCopy.you, MaterialTheme.colorScheme.primary)
        } else {
            Text(level.joinToString(" · ") { it.label }, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
            Text(StartProjectCopy.inParallel(level.size), style = MaterialTheme.typography.labelMedium, color = muted)
        }
    }
}

/** "Now" and "You" beside a task of the plan. */
@Composable
private fun StartPill(text: String, tint: Color) = Text(text, Modifier.background(tint.copy(alpha = 0.16f), RoundedCornerShape(50)).padding(horizontal = 7.dp, vertical = 1.dp),
    style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = tint)

/** A section's head: small, upper-cased, secondary. */
@Composable
private fun StartCardHead(title: String) = Text(title.uppercase(), Modifier.padding(top = 6.dp), style = MaterialTheme.typography.labelSmall,
    fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)

/** The grouped panel the card's Plan and How it runs sit in, rows divided by hairlines. */
@Composable
private fun StartCardPanel(content: @Composable ColumnScope.() -> Unit) = Column(Modifier.fillMaxWidth()
    .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(12.dp))
    .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.18f), RoundedCornerShape(12.dp)), content = content)
