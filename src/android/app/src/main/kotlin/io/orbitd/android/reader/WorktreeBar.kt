package io.orbitd.android.reader

import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.foundation.text.KeyboardOptions
import io.orbitd.android.projects.RunSettings
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.cards.PullRequestTone
import kotlinx.coroutines.delay
import kotlinx.serialization.json.*
import java.time.Instant
import io.orbitd.android.ui.OrbitDropdownMenu

private fun JsonObject.strings(key: String) = (get(key) as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
private fun JsonObject.flag(key: String) = (get(key) as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull

/**
 * The worktree bar above the composer (iOS `WorktreeBar`, web's `SessionOutputs`): the branch this session's
 * work lives on — a coordinator's project integration line (A06-8) — with its summary opening the
 * commits or changed files, and the git-state-driven action on the right: Commit while the tree is dirty, Merge once
 * it is clean, then the runner's answer (Merging…, ✓ Merged, ✓ In main, Resolve in session, Retry merge).
 * A session without a worktree, which edits its workspace's folder directly, gets the amber notice instead. [sending] is the
 * composer's message on its way, which holds Merge back before the record says the turn is queued (A06-14).
 */
@Composable
internal fun WorktreeBar(model: WorktreeModel, sending: Boolean = false, open: (String) -> Unit) {
    val state by model.state.collectAsState()
    val l10n = LocalOrbitL10n.current
    SideEffect { model.l10n = l10n }
    val d = state.detail ?: return
    val files = ChangedFile.of(d)
    val commits = remember(d["branchCommits"]) { BranchCommit.of(d) }
    val dirty = d.flag("worktreeDirty")
    val recovery = (d["mergeRecovery"] as? JsonObject)?.let { MergeRecovery.of(it) }
    when (WorktreeBarLogic.mode(d.string("isolationStatus"), d.string("branch"), files.size, d.string("mergeStatus"),
        d.string("commitStatus"), recovery != null, hasCommitWork = commits != null && (commits.isNotEmpty() || dirty == true))) {
        WorktreeBarLogic.Mode.HIDDEN -> Unit
        WorktreeBarLogic.Mode.NOT_ISOLATED -> SharedFolderNotice(model, state, d)
        WorktreeBarLogic.Mode.WORKTREE -> Pill(model, state, d, d.string("branch")!!, files, commits, dirty, recovery, sending, open)
    }
}

/**
 * The notice of a session without a worktree (web's `SharedFolderNotice`, docs/mocks/nogit-folder-notice): which folder it edits
 * directly and why, what that costs, and the way out — Initialize git… for a folder that is not a repository — with ✕, which keeps
 * such a folder as it is for the whole workspace, or hides a repository git couldn't branch for this session. Gone once the
 * workspace has answered it, and held back until its record has been read, so an answered notice doesn't flash up; with no
 * workspace known, it only says so.
 */
@Composable
private fun SharedFolderNotice(model: WorktreeModel, state: WorktreeState, d: JsonObject) {
    val workspaceId = (d["workspace"] as? JsonObject)?.string("id")
    var read by remember(workspaceId) { mutableStateOf(workspaceId == null) }
    LaunchedEffect(workspaceId) { workspaceId?.let { model.loadWorkspace(it) }; read = true }
    var hidden by rememberSaveable { mutableStateOf(false) }
    var confirming by rememberSaveable { mutableStateOf(false) }
    val ws = state.workspace
    val notice = WorktreeBarLogic.sharedFolder(ws?.flag("workDirIsGit"), ws?.flag("autoInitGit"), ws?.flag("enableWorktree"))
    if (!read || hidden || notice == WorktreeBarLogic.SharedFolder.HIDDEN) return
    val notGit = notice == WorktreeBarLogic.SharedFolder.NOT_GIT
    val path = ws?.string("workDir")
    val l10n = LocalOrbitL10n.current
    val words = remember(l10n.language) { SharedFolderWords(l10n) }
    val warning = LocalOrbitColors.current.needsYou
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val shape = RoundedCornerShape(8.dp)
    Column(Modifier.fillMaxWidth().padding(bottom = 6.dp).clip(shape).background(warning.copy(alpha = 0.12f))
        .border(1.dp, warning.copy(alpha = 0.4f), shape).padding(horizontal = 10.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            val (before, folder, after) = words.headline(notice, path)
            // The headline takes what the actions leave, wrapping on a phone; Initialize git… and ✕ keep their size.
            Text(buildAnnotatedString {
                append(before)
                if (path == null) append(folder) else withStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Medium)) { append(folder) }
                append(after)
            }, Modifier.weight(1f), color = warning, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
            if (workspaceId != null) {
                if (notGit) PillButton(words.INITIALIZE, tint = warning, enabled = !state.busy) { confirming = true }
                Text("✕", Modifier.clickable(role = Role.Button) { if (notGit) model.keepShared(workspaceId) else hidden = true }
                    .semantics { contentDescription = if (notGit) words.KEEP_PLAIN else words.HIDE_HERE }
                    .padding(horizontal = 4.dp, vertical = 2.dp), color = secondary, style = MaterialTheme.typography.labelLarge)
            }
        }
        Text(if (notGit) words.NOT_GIT_DETAIL else words.NO_BRANCH_DETAIL, color = secondary, style = MaterialTheme.typography.bodySmall)
    }
    if (confirming && workspaceId != null) InitializeGitDialog(path, ws?.string("name"), { confirming = false; model.initializeGit(workspaceId) }) { confirming = false }
}

/** Initialize git…'s confirmation (web's `askEnableIsolation`): the folder, then what the runner will do to it, step by step. */
@Composable
private fun InitializeGitDialog(path: String?, workspace: String?, confirm: () -> Unit, close: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val words = remember(l10n.language) { SharedFolderWords(l10n) }
    AlertDialog(onDismissRequest = close, title = { Text(words.CONFIRM_TITLE) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                path?.let { Text(it, Modifier.clip(RoundedCornerShape(4.dp)).background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f))
                    .padding(horizontal = 6.dp, vertical = 1.dp), fontFamily = FontFamily.Monospace) }
                Text(words.confirmLead(workspace))
                words.confirmSteps.forEach { step -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Text("•"); Text(step) } }
                Text(words.CONFIRM_AFTER)
            }
        },
        confirmButton = { TextButton(onClick = confirm) { Text(words.CONFIRM) } },
        dismissButton = { TextButton(onClick = close) { Text(l10n.t(Common.cancel)) } })
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Pill(model: WorktreeModel, state: WorktreeState, d: JsonObject, branch: String, files: List<ChangedFile>,
    commits: List<BranchCommit>?, dirty: Boolean?, recovery: MergeRecovery?, sending: Boolean, open: (String) -> Unit) {
    val clipboard = LocalClipboardManager.current
    val l10n = LocalOrbitL10n.current
    var sheet by rememberSaveable { mutableStateOf<String?>(null) }
    var menu by remember { mutableStateOf(false) }
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(1_500); copied = false } }
    // A main checkout Move's line offers View changes: this worktree's changes, as the branch summary opens them.
    val mainCheckout = LocalMainCheckout.current
    val mainCheckoutSheet = mainCheckout?.state?.collectAsState()?.value?.sheet
    LaunchedEffect(mainCheckoutSheet) {
        if (mainCheckoutSheet == MainCheckoutState.Sheet.WORKTREE_CHANGES) { sheet = "diff-all"; mainCheckout.open(null) }
    }
    val displayBranch = WorktreeBarLogic.displayBranch(d, branch)
    val runStatus = d.string("runStatus") ?: d.string("status")
    val committed = WorktreeBarLogic.committed(d, runStatus)
    // The session's authoritative run status gates Commit and Merge: a clean mid-turn tree is a checkpoint, not finished work.
    // A queued turn, a message on its way and a parked session's running sub-agents count too; the recovery review reads the same gate.
    val turnActive = WorktreeBarLogic.turnActive(runStatus, WorktreeBarLogic.runningSubagents(d), sending)
    val primary = WorktreeBarLogic.primary(dirty, committed, turnActive)
    val add = files.sumOf { maxOf(0, it.additions) }
    val del = files.sumOf { maxOf(0, it.deletions) }
    val canOpen = commits != null || files.isNotEmpty()
    val summary = if (commits == null) statText(add, del, files.size, primary == WorktreeBarLogic.Primary.MERGE)
        else commitStatText(commits.size, files.size, dirty == true, add, del)
    val commitFailure = WorktreeBarLogic.commitFailure(d.string("commitStatus"), d.string("commitError"), d.string("commitResultMessage"), l10n)
    val conflict = if (commitFailure != null) null else WorktreeBarLogic.mergeConflict(d.string("mergeStatus"), d.string("mergeError"),
        d.string("mergeTarget"), branch, l10n)
    val failure = if (commitFailure != null || conflict != null) null else WorktreeBarLogic.failureMessage(d.string("mergeStatus"),
        d.string("mergeError"), d.string("commitStatus"), d.string("commitError"), l10n)
    val shape = RoundedCornerShape(8.dp)
    Column(Modifier.fillMaxWidth().padding(bottom = 6.dp).clip(shape).background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.04f))
        .border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.1f), shape).testTag("worktree-bar")) {
        Column(Modifier.padding(horizontal = 10.dp, vertical = 3.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.heightIn(min = 24.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                // The branch and its summary open the diff; copying is the long press, so a tap never copies by surprise.
                Box(Modifier.weight(1f)) {
                    BranchSummary(Modifier.combinedClickable(enabled = true, onClickLabel = if (canOpen) l10n.t(Projects.landingCardViewDiff) else null,
                        onLongClickLabel = l10n.t(Sessions.consoleCopyBranch), onLongClick = { menu = true },
                        onClick = { if (canOpen) sheet = "diff" else menu = true }), prioritizeSummary = commits != null) {
                        BranchPill(displayBranch, copied)
                        Text(summary, fontFamily = FontFamily.Monospace,
                            style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    OrbitDropdownMenu(menu, { menu = false }) {
                        DropdownMenuItem(text = { Text(l10n.t(Sessions.consoleCopyBranch)) }, onClick = {
                            clipboard.setText(AnnotatedString(displayBranch)); copied = true; menu = false })
                    }
                }
                when (primary) {
                    WorktreeBarLogic.Primary.COMMIT -> CommitControl(model, state, d, turnActive)
                    WorktreeBarLogic.Primary.MERGE -> MergeControl(model, state, d, branch, recovery)
                    WorktreeBarLogic.Primary.NONE -> Unit
                }
            }
            if (commitFailure != null) key(d.string("commitError")) { CommitFailureView(model, state, commitFailure, branch) }
        }
        // A failed merge is its own section under the row, inset from the bar's edges (web's `.wt-merge-inset`).
        if (recovery == null && (conflict != null || failure != null)) {
            HorizontalDivider(color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
            Row(Modifier.fillMaxWidth().padding(start = 10.dp, end = 4.dp, top = 9.dp, bottom = 10.dp), verticalAlignment = Alignment.Top) {
                Column(Modifier.weight(1f)) {
                    if (conflict != null) key(d.string("mergeError")) { MergeConflictView(conflict) } else if (failure != null) FailureLine(failure)
                }
                DismissButton(enabled = !state.busy) { model.dismissMergeFailure() }
            }
        }
        // A merge held for target recovery: what holds it, one line, and the review behind it.
        if (commitFailure == null && recovery != null) {
            HorizontalDivider()
            MergeRecoveryRow(recovery, working = d.string("mergeStatus") == "pending") { sheet = "recovery" }
        }
    }
    when (sheet) {
        "diff" -> WorktreeChanges(model, state, files, commits, dirty == true) { sheet = null }
        // Opened from the main checkout, which names no commit: the whole branch, as the web drawer opens.
        "diff-all" -> WorktreeChanges(model, state, files, commits, dirty == true, startOnAllChanges = true) { sheet = null }
        // Once the recovery is gone — merged, or cleared — its review closes itself.
        "recovery" -> if (recovery != null) MergeRecoveryReview(model, d, recovery, turnActive, open) { sheet = null } else LaunchedEffect(Unit) { sheet = null }
    }
}

/**
 * Commit summaries take their width first. The legacy summary continues sharing space with the branch.
 */
@Composable
private fun BranchSummary(modifier: Modifier, prioritizeSummary: Boolean, content: @Composable () -> Unit) = Layout(content, modifier) { measurables, constraints ->
    val (branch, summary) = measurables
    val gap = 8.dp.roundToPx()
    val loose = constraints.copy(minWidth = 0)
    val (left, right, spacing) = if (prioritizeSummary) {
        val stat = summary.measure(loose)
        val remaining = (constraints.maxWidth - stat.width - gap).coerceAtLeast(0)
        val pill = branch.measure(loose.copy(maxWidth = remaining))
        Triple(pill, stat, if (pill.width > 0) gap else 0)
    } else {
        val room = (constraints.maxWidth - gap).coerceAtLeast(0)
        val branchFirst = branch.maxIntrinsicWidth(constraints.maxHeight) <= summary.maxIntrinsicWidth(constraints.maxHeight)
        val first = (if (branchFirst) branch else summary).measure(loose.copy(maxWidth = room / 2))
        val second = (if (branchFirst) summary else branch).measure(loose.copy(maxWidth = room - first.width))
        if (branchFirst) Triple(first, second, gap) else Triple(second, first, gap)
    }
    val height = maxOf(left.height, right.height)
    layout(left.width + spacing + right.width, height) {
        if (!prioritizeSummary || left.width > 0) left.place(0, (height - left.height) / 2)
        right.place(left.width + spacing, (height - right.height) / 2)
    }
}

@Composable
private fun BranchPill(branch: String, copied: Boolean) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.05f))
        .border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.1f), RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(if (copied) "✓" else "⎇", color = if (copied) LocalOrbitColors.current.success else secondary, style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.clearAndSetSemantics { })
        Text(branchLabel(branch, secondary), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall,
            maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.widthIn(max = 220.dp))
    }
}

/** `orbit/<slug>-<hash>` with the prefix and hash dimmed, so the slug reads first (web's `BranchLabel`). */
internal fun branchLabel(branch: String, dim: Color): AnnotatedString = buildAnnotatedString {
    val parts = WorktreeBarLogic.branchParts(branch)
    if (parts == null) append(branch) else {
        withStyle(SpanStyle(color = dim)) { append(parts.first) }
        append(parts.second)
        withStyle(SpanStyle(color = dim)) { append(parts.third) }
    }
}

@Composable
private fun statText(add: Int, del: Int, count: Int, committed: Boolean): AnnotatedString {
    val semantic = LocalOrbitColors.current
    val error = MaterialTheme.colorScheme.error
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val l10n = LocalOrbitL10n.current
    return buildAnnotatedString {
        withStyle(SpanStyle(color = semantic.success)) { append("+$add") }
        withStyle(SpanStyle(color = error)) { append(" −$del") }
        withStyle(SpanStyle(color = secondary)) {
            append(" " + l10n.t(if (committed) Sessions.consoleWorktreeFilesCommitted else Sessions.consoleWorktreeFiles, mapOf("count" to count)))
        }
    }
}

@Composable
private fun commitStatText(count: Int, fileCount: Int, dirty: Boolean, add: Int, del: Int): AnnotatedString {
    val success = LocalOrbitColors.current.success
    val error = MaterialTheme.colorScheme.error
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val l10n = LocalOrbitL10n.current
    return buildAnnotatedString {
        append(CommitsLogic.barLabel(count, fileCount, dirty, l10n))
        if (count > 0) {
            withStyle(SpanStyle(color = secondary)) { append(" · ") }
            withStyle(SpanStyle(color = success)) { append("+$add") }
            withStyle(SpanStyle(color = error)) { append(" −$del") }
        }
    }
}

/** Commit while the live worktree is dirty: Committing… while pending, Retry commit after a failure; held while a turn runs. */
@Composable
private fun CommitControl(model: WorktreeModel, state: WorktreeState, d: JsonObject, turnActive: Boolean) {
    val status = d.string("commitStatus")
    val pending = status == "pending"
    val l10n = LocalOrbitL10n.current
    PillButton(l10n.t(if (pending) Sessions.consoleCommitting else if (status == "error") Sessions.consoleRetryCommit else Sessions.approvalMergeCommit),
        tint = if (status == "error") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
        enabled = !pending && !turnActive && !state.busy) { model.commit() }
}

/** Merge to the target (iOS `WorktreeMergeControl`), its target re-pointable from the caret until the merge is pressed. */
@Composable
private fun MergeControl(model: WorktreeModel, state: WorktreeState, d: JsonObject, branch: String, recovery: MergeRecovery?) {
    val status = d.string("mergeStatus")
    val targets = d.strings("mergeTargets")
    // It may name a branch that doesn't exist yet.
    var picked by rememberSaveable(d.string("id")) { mutableStateOf<String?>(null) }
    val defaultTarget = WorktreeBarLogic.mergeTarget(d)
    val worktreeBranch = d.string("worktreeBranch")
    val warning = LocalOrbitColors.current.needsYou
    val error = MaterialTheme.colorScheme.error
    val l10n = LocalOrbitL10n.current
    when {
        // The agent ran `git checkout -b` in the worktree: Merge would act on the tracked branch, not the work.
        !worktreeBranch.isNullOrEmpty() && worktreeBranch != branch -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Text(l10n.t(Sessions.consoleDivergedOn, mapOf("branch" to worktreeBranch)), color = warning, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold,
                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 160.dp).semantics {
                    contentDescription = l10n.t(Sessions.consoleDivergedTip, mapOf("worktree" to worktreeBranch, "tracked" to branch))
                })
            PillButton(l10n.t(if (state.busy) Sessions.consoleAdopting else Sessions.consoleAdopt), tint = warning, enabled = !state.busy) { model.adoptBranch() }
        }
        recovery != null && d.flag("mergeRecoverySupported") == true -> Unit
        status == "merged" -> {
            val target = d.string("mergeTarget")
            Chip(if (target != null && target != "main" && target != "master") l10n.t(Sessions.consoleMergedArrow, mapOf("target" to target))
                else l10n.t(Sessions.consoleMerged))
        }
        d.flag("branchMerged") == true && status == null ->
            Chip(l10n.t(Sessions.consoleMergeIn, mapOf("target" to
                (d.string("mergeTarget") ?: if ("main" in targets) "main" else if ("master" in targets) "master" else "main"))))
        status == "pull_request" -> {
            val line = WorktreeBarLogic.mergePullRequestLine(d["mergePullRequest"] as? JsonObject, d.string("mergeTarget") ?: defaultTarget ?: "main", l10n)
            val uri = LocalUriHandler.current
            val ink = when (line.tone) {
                PullRequestTone.BLUE -> MaterialTheme.colorScheme.primary
                PullRequestTone.GREEN -> LocalOrbitColors.current.success
                PullRequestTone.RED -> error
                PullRequestTone.AMBER -> warning
            }
            Text(if (line.url != null) "${line.label} ↗" else line.label, color = ink, style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 220.dp).semantics { contentDescription = "${line.label}. ${line.detail}" }
                    .then(line.url?.let { url -> Modifier.clickable(role = Role.Button) { uri.openUri(url) } } ?: Modifier))
        }
        status == "pending" -> PillButton(l10n.t(Sessions.transcriptBandMerging), enabled = false) {}
        status == "conflict" -> {
            val onto = WorktreeBarLogic.conflictTarget(d.string("mergeTarget"), targets, (d["agent"] as? JsonObject)?.string("defaultMergeTarget"))
            PillButton(l10n.t(if (state.busy) Sessions.consoleMergeResuming else Common.resolveInSession), tint = error, enabled = !state.busy) {
                model.resolveInSession(branch, onto)
            }
        }
        status == "error" -> {
            val target = picked ?: d.string("mergeTarget") ?: defaultTarget
            MergeSplit(l10n.t(Sessions.consoleRetryMergeTo, mapOf("target" to (target ?: "main"))), error, state.busy, targets, target, { model.merge(target) }) { picked = it }
        }
        else -> {
            val target = picked ?: defaultTarget
            MergeSplit(l10n.t(Sessions.projectMergeTo, mapOf("branch" to (target ?: "main"))), MaterialTheme.colorScheme.primary, state.busy, targets, target, { model.merge(target) }) { picked = it }
        }
    }
}

/** The merge button and its target caret as one capsule; the caret opens the Merge into picker. */
@Composable
private fun MergeSplit(title: String, tint: Color, busy: Boolean, targets: List<String>, current: String?, merge: () -> Unit, pick: (String) -> Unit) {
    val c = if (busy) MaterialTheme.colorScheme.onSurfaceVariant else tint
    var search by remember { mutableStateOf(false) }
    val choose = LocalOrbitL10n.current.t(Sessions.consoleMergeChooseBranch)
    Row(Modifier.clip(CircleShape).background(c.copy(alpha = if (busy) 0.08f else 0.14f)).border(1.dp, c.copy(alpha = 0.3f), CircleShape),
        verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.clickable(enabled = !busy, role = Role.Button) { merge() }
            .padding(start = 10.dp, end = if (targets.isEmpty()) 10.dp else 9.dp, top = 3.dp, bottom = 3.dp),
            color = c, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, maxLines = 1)
        if (targets.isNotEmpty()) {
            Box(Modifier.width(1.dp).height(18.dp).background(c.copy(alpha = 0.3f)))
            Text("⌄", Modifier.clickable(onClickLabel = choose) { search = true }
                .semantics { contentDescription = choose }.padding(horizontal = 8.dp, vertical = 4.dp),
                color = c, fontWeight = FontWeight.SemiBold)
        }
    }
    if (search) MergeTargetPicker(targets, current, { search = false }) { search = false; pick(it) }
}

/** A searchable list of branches to merge into; a typed name it does not hold is offered as itself, as MainBranchPicker does
 * (docs/mocks/project-main-branch/02-ios.png). */
@Composable
private fun MergeTargetPicker(targets: List<String>, current: String?, close: () -> Unit, pick: (String) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    val l10n = LocalOrbitL10n.current
    val filtered = query.trim().lowercase().let { q -> if (q.isEmpty()) targets else targets.filter { it.lowercase().contains(q) } }
    val typed = WorktreeBarLogic.typedTarget(query, targets)
    Dialog(close) { Surface(shape = RoundedCornerShape(16.dp)) { Column(Modifier.padding(16.dp).heightIn(max = 520.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(l10n.t(Projects.worktreeMergeIntoTitle), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
            TextButton(onClick = close) { Text(l10n.t(Common.cancel)) }
        }
        OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(), placeholder = { Text(l10n.t(Projects.startRunTypeABranch)) }, singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false))
        if (filtered.isEmpty() && typed == null) Text(l10n.t(Projects.worktreeNoResultsFor, mapOf("query" to query)), Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        LazyColumn(Modifier.weight(1f, fill = false)) { items(filtered, key = { it }) { b ->
            Row(Modifier.fillMaxWidth().clickable { pick(b) }.padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(branchLabel(b, MaterialTheme.colorScheme.onSurfaceVariant), Modifier.weight(1f), fontFamily = FontFamily.Monospace,
                    maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                if (b == current) Text("✓", color = MaterialTheme.colorScheme.primary)
            }
        } }
        if (typed != null) {
            Text(RunSettings.useBranch(typed, l10n), Modifier.fillMaxWidth().clickable { pick(typed) }.padding(vertical = 12.dp),
                color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            Text(l10n.t(Sessions.consoleMergeTypedNote), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    } } }
}

/** A failed commit: what happened, why and what to do, git's own words behind "Show git output" (web's `CommitFailure`). */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun CommitFailureView(model: WorktreeModel, state: WorktreeState, failure: WorktreeBarLogic.CommitFailure, branch: String) {
    val clipboard = LocalClipboardManager.current
    var showGit by rememberSaveable { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    val error = MaterialTheme.colorScheme.error
    val l10n = LocalOrbitL10n.current
    Box { Column(Modifier.combinedClickable(onClick = {}, onLongClick = { menu = true }, onLongClickLabel = l10n.t(Projects.worktreeCopyFailureReason)),
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text("⊗ ${failure.headline}", color = error, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
        SelectionContainer { Text(failure.why, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall) }
        Row(Modifier.padding(top = 2.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            PillButton(l10n.t(if (state.busy) Sessions.consoleMergeResuming else Common.resolveInSession), tint = error, enabled = !state.busy) {
                model.resolveCommitInSession(branch, failure.why)
            }
            if (failure.gitOutput != null) Text(l10n.t(if (showGit) Sessions.consoleGitOutputHide else Sessions.consoleGitOutputShow), Modifier.clickable { showGit = !showGit }
                .semantics { stateDescription = l10n.t(if (showGit) Sessions.transcriptFilterShown else Projects.worktreeHidden) }, color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall)
        }
        if (showGit && failure.gitOutput != null) SelectionContainer {
            Text(failure.gitOutput, Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.05f))
                .padding(horizontal = 8.dp, vertical = 6.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    OrbitDropdownMenu(menu, { menu = false }) {
        DropdownMenuItem(text = { Text(l10n.t(Projects.worktreeCopyFailureReason)) }, onClick = { clipboard.setText(AnnotatedString(failure.why)); menu = false })
        failure.gitOutput?.let { output -> DropdownMenuItem(text = { Text(l10n.t(Projects.worktreeCopyGitOutput)) }, onClick = { clipboard.setText(AnnotatedString(output)); menu = false }) }
    } }
}

/** A failed merge's reason, with the copy a reader needs to take it elsewhere. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FailureLine(message: String) {
    val clipboard = LocalClipboardManager.current
    var menu by remember { mutableStateOf(false) }
    val error = MaterialTheme.colorScheme.error
    val copyReason = LocalOrbitL10n.current.t(Projects.worktreeCopyFailureReason)
    Box { Row(Modifier.combinedClickable(onClick = {}, onLongClick = { menu = true }, onLongClickLabel = copyReason)
        .semantics(mergeDescendants = true) { contentDescription = message }, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("⚠", color = error, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
        Text(message, color = error, style = MaterialTheme.typography.bodySmall, maxLines = 6, overflow = TextOverflow.Ellipsis)
    }
    OrbitDropdownMenu(menu, { menu = false }) {
        DropdownMenuItem(text = { Text(copyReason) }, onClick = { clipboard.setText(AnnotatedString(message)); menu = false })
    } }
}

/** The ✕ that closes a failed merge's section (web's `.wt-merge-dismiss`), in its top corner, clear of the message. */
@Composable
private fun DismissButton(enabled: Boolean, dismiss: () -> Unit) {
    val label = LocalOrbitL10n.current.t(Common.dismiss)
    Box(Modifier.offset(y = (-6).dp).size(32.dp).clip(CircleShape).clickable(enabled = enabled, onClickLabel = label, onClick = dismiss)
        .semantics { contentDescription = label; role = Role.Button }.testTag("merge-failure-dismiss"), contentAlignment = Alignment.Center) {
        Text("✕", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
    }
}

/** A merge conflict (web's conflict panel): what happened, then the by-hand recipe as two steps, each command a tap to copy. */
@Composable
private fun MergeConflictView(conflict: WorktreeBarLogic.MergeConflict) {
    val clipboard = LocalClipboardManager.current
    var showGit by rememberSaveable { mutableStateOf(false) }
    var copied by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(copied) { if (copied != null) { delay(1_500); copied = null } }
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val sunken = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f)
    val l10n = LocalOrbitL10n.current
    Column(Modifier.testTag("merge-conflict"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text("⊗ ${conflict.headline}", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.SemiBold)
        Text(buildAnnotatedString {
            val button = l10n.t(Common.resolveInSession)
            val at = conflict.why.indexOf(button)
            if (at < 0) append(conflict.why) else {
                append(conflict.why.substring(0, at))
                withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)) { append(button) }
                append(conflict.why.substring(at + button.length))
            }
        }, color = secondary, style = MaterialTheme.typography.bodySmall)
        conflict.steps.forEachIndexed { i, step ->
            Row(Modifier.padding(top = 2.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(Modifier.size(16.dp).clip(CircleShape).background(sunken), contentAlignment = Alignment.Center) {
                    Text("${i + 1}", color = secondary, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold)
                }
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(step.place, color = secondary, style = MaterialTheme.typography.bodySmall)
                    Text(if (copied == step.command) l10n.t(Sessions.transcriptCopied) else step.command,
                        Modifier.clip(RoundedCornerShape(6.dp)).background(sunken)
                            .clickable(onClickLabel = l10n.t(Projects.worktreeCopyCommandLabel)) { clipboard.setText(AnnotatedString(step.command)); copied = step.command }
                            .padding(horizontal = 7.dp, vertical = 2.dp),
                        color = secondary, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        if (conflict.gitOutput != null) {
            Text(l10n.t(if (showGit) Sessions.consoleGitOutputHide else Sessions.consoleGitOutputShow), Modifier.padding(top = 2.dp).clickable { showGit = !showGit }
                .semantics { stateDescription = l10n.t(if (showGit) Sessions.transcriptFilterShown else Projects.worktreeHidden) }, color = secondary, style = MaterialTheme.typography.bodySmall)
            if (showGit) SelectionContainer {
                Text(conflict.gitOutput, Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).background(sunken)
                    .padding(horizontal = 8.dp, vertical = 6.dp), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall,
                    color = secondary)
            }
        }
    }
}

@Composable
internal fun PillButton(title: String, tint: Color = MaterialTheme.colorScheme.primary, enabled: Boolean = true, action: () -> Unit) {
    val c = if (enabled) tint else MaterialTheme.colorScheme.onSurfaceVariant
    Text(title, Modifier.clip(CircleShape).background(c.copy(alpha = if (enabled) 0.14f else 0.08f)).border(1.dp, c.copy(alpha = 0.3f), CircleShape)
        .clickable(enabled = enabled, role = Role.Button) { action() }.padding(horizontal = 10.dp, vertical = 3.dp),
        color = c, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, maxLines = 1)
}

@Composable
private fun Chip(title: String) = Text(title, color = LocalOrbitColors.current.success, style = MaterialTheme.typography.labelLarge,
    fontWeight = FontWeight.SemiBold, maxLines = 1)

/** Branch history and the changed files share the same branch-wide patches and binary previews. */
@Composable
private fun WorktreeChanges(model: WorktreeModel, state: WorktreeState, files: List<ChangedFile>,
    commits: List<BranchCommit>?, dirty: Boolean, initialFile: String? = null, startOnAllChanges: Boolean = false,
    close: () -> Unit) {
    var tab by rememberSaveable {
        mutableStateOf(if (startOnAllChanges) CommitsLogic.Tab.ALL_CHANGES else CommitsLogic.initialTab(commits?.size, initialFile))
    }
    var sha by rememberSaveable { mutableStateOf<String?>(null) }
    var file by rememberSaveable { mutableStateOf(initialFile) }
    val commit = commits?.firstOrNull { it.sha == sha }
    // Use the branch's status for its diff (for example, a binary file removed by a later commit).
    val shown = file?.let { path ->
        files.firstOrNull { it.path == path } ?: commit?.files?.firstOrNull { it.path == path }
    }
    val allFilesScroll = rememberLazyListState()
    val commitsScroll = rememberLazyListState()
    val commitFilesScroll = key(commit?.sha) { rememberLazyListState() }
    val back: () -> Unit = {
        when {
            shown != null -> file = null
            commit != null -> { file = null; sha = null }
            else -> close()
        }
    }
    val live = (state.detail?.string("runStatus") ?: state.detail?.string("status")) in setOf("RUNNING", "AWAITING_INPUT", "INTERRUPTED")
    val l10n = LocalOrbitL10n.current
    // Re-read when a heartbeat changes the file summary while the sheet stays open.
    LaunchedEffect(files) { model.loadDiff(live) }
    Dialog(back, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize().safeDrawingPadding()) { Column {
            Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                when {
                    commit != null -> {
                        val label = l10n.t(if (shown != null) Projects.worktreeBackToCommit else Projects.worktreeBackToCommits)
                        IconButton(onClick = back, modifier = Modifier.semantics { contentDescription = label }) {
                            Text("←", Modifier.clearAndSetSemantics {}, style = MaterialTheme.typography.titleLarge)
                        }
                    }
                    shown != null -> TextButton(onClick = back) { Text(l10n.t(Projects.worktreeChangesBack)) }
                }
                Text(shown?.path?.substringAfterLast('/') ?: commit?.let { CommitsLogic.shortSha(it.sha) } ?: l10n.t(Projects.worktreeChangesTitle),
                    Modifier.weight(1f).then(if (commit == null && shown == null) Modifier.padding(start = 12.dp) else Modifier),
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                TextButton(onClick = close) { Text(l10n.t(Common.done)) }
            }
            HorizontalDivider()
            when {
                shown != null -> if (shown.binary) key(shown.path) { WorktreeFilePreview(model, shown) }
                    else DiffFileView(state, shown)
                commit != null && commits != null -> CommitDetails(commit, commits, dirty, commitFilesScroll) { file = it }
                else -> {
                    val showingCommits = !commits.isNullOrEmpty() &&
                        (tab ?: CommitsLogic.initialTab(commits.size, initialFile)) == CommitsLogic.Tab.COMMITS
                    if (!commits.isNullOrEmpty()) {
                        PrimaryTabRow(selectedTabIndex = if (showingCommits) 0 else 1) {
                            Tab(showingCommits, { tab = CommitsLogic.Tab.COMMITS },
                                text = { Text(l10n.t(Projects.branchCommitsTab, mapOf("count" to CommitsLogic.count(commits.size)))) })
                            Tab(!showingCommits, { tab = CommitsLogic.Tab.ALL_CHANGES },
                                text = { Text(l10n.t(Projects.branchAllChangesCount, mapOf("count" to files.size))) })
                        }
                    }
                    if (showingCommits && commits != null) {
                        CommitList(commits, dirty, state.detail, commitsScroll, selectTab = { tab = it }) {
                            tab = CommitsLogic.Tab.COMMITS
                            sha = it
                            file = null
                        }
                    } else LazyColumn(Modifier.fillMaxSize().testTag("worktree-files"), state = allFilesScroll) {
                        items(files, key = { it.path }) { f -> DiffFileRow(f) { file = f.path }; HorizontalDivider() }
                    }
                }
            }
        } }
    }
}

/**
 * One commit on its own screen, for a list that is not a worktree's (the main checkout's commits not pushed): the worktree's
 * commit details, then a file's diff. ← and system back step back to the commit, then to the list; Done leaves.
 */
@Composable
internal fun CommitScreen(commit: BranchCommit, patches: List<JsonObject>, loading: Boolean, loadPatches: () -> Unit,
    back: () -> Unit, done: () -> Unit) {
    var file by rememberSaveable(commit.sha) { mutableStateOf<String?>(null) }
    val shown = file?.let { path -> commit.files.firstOrNull { it.path == path } }
    val step: () -> Unit = { if (shown != null) file = null else back() }
    LaunchedEffect(commit.sha) { loadPatches() }
    val l10n = LocalOrbitL10n.current
    Dialog(step, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize().safeDrawingPadding().testTag("commit-screen")) { Column {
            Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                val label = l10n.t(if (shown != null) Projects.worktreeBackToCommit else Projects.worktreeBackToNotPushed)
                IconButton(onClick = step, modifier = Modifier.semantics { contentDescription = label }) {
                    Text("←", Modifier.clearAndSetSemantics {}, style = MaterialTheme.typography.titleLarge)
                }
                Text(shown?.path?.substringAfterLast('/') ?: CommitsLogic.shortSha(commit.sha), Modifier.weight(1f),
                    style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                TextButton(onClick = done) { Text(l10n.t(Common.done)) }
            }
            HorizontalDivider()
            if (shown != null) DiffFileView(WorktreeState(diff = patches, diffLoading = loading), shown)
            else CommitDetails(commit, listOf(commit), false, rememberLazyListState()) { file = it }
        } }
    }
}

@Composable
private fun CommitList(commits: List<BranchCommit>, dirty: Boolean, detail: JsonObject?, scroll: LazyListState,
    selectTab: (CommitsLogic.Tab) -> Unit, open: (String) -> Unit) {
    val base = detail?.string("baseSha")?.takeIf { it.isNotEmpty() }
    val target = detail?.string("mergeTarget")?.takeIf { it.isNotEmpty() } ?: "main"
    val now = Instant.now()
    val l10n = LocalOrbitL10n.current
    LazyColumn(Modifier.fillMaxSize(), state = scroll) {
        CommitsLogic.pendingRowTarget(dirty)?.let { pendingTab ->
            item {
                CommitListRow(l10n.t(Projects.branchPendingTitle), l10n.t(Projects.branchNotCommittedYet),
                    dot = LocalOrbitColors.current.needsYou) { selectTab(pendingTab) }
                HorizontalDivider()
            }
        }
        items(commits, key = { it.sha }) { entry ->
            val meta = "${CommitsLogic.shortSha(entry.sha)} · ${CommitsLogic.age(entry.committedAt, now, l10n)} · " +
                CommitsLogic.filesLabel(entry.files.size, entry.filesTruncated, l10n)
            val saved = CommitsLogic.savedByLabel(entry.savedBy, l10n)
            CommitListRow(entry.subject.ifEmpty { l10n.t(Projects.branchNoMessage) }, meta, saved) { open(entry.sha) }
            HorizontalDivider()
        }
        if (base != null) item {
            Text(l10n.t(Projects.branchBasedOnAt, mapOf("target" to target, "sha" to CommitsLogic.shortSha(base))), Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CommitListRow(subject: String, meta: String, saved: String? = null,
    dot: Color = MaterialTheme.colorScheme.onSurfaceVariant, open: () -> Unit) {
    ListItem(
        headlineContent = { Text(subject, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        modifier = Modifier.clickable(onClick = open, role = Role.Button),
        supportingContent = {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(meta, style = MaterialTheme.typography.bodySmall)
                if (saved != null) Text(saved,
                    Modifier.background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(4.dp))
                        .padding(horizontal = 4.dp),
                    color = MaterialTheme.colorScheme.onSecondaryContainer, style = MaterialTheme.typography.labelSmall)
            }
        },
        leadingContent = { Box(Modifier.size(8.dp).background(dot, CircleShape)) },
    )
}

@Composable
private fun CommitDetails(commit: BranchCommit, commits: List<BranchCommit>, dirty: Boolean,
    scroll: LazyListState, open: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    LazyColumn(Modifier.fillMaxSize(), state = scroll) {
        item {
            val add = commit.files.sumOf { maxOf(0, it.additions) }
            val del = commit.files.sumOf { maxOf(0, it.deletions) }
            val age = CommitsLogic.age(commit.committedAt, Instant.now(), l10n)
            val count = CommitsLogic.filesLabel(commit.files.size, commit.filesTruncated, l10n)
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(commit.subject.ifEmpty { l10n.t(Projects.branchNoMessage) }, style = MaterialTheme.typography.titleLarge)
                Text("$age · +$add −$del · $count", color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall)
                if (!commit.body.isNullOrBlank()) Text(commit.body, style = MaterialTheme.typography.bodyMedium)
            }
            if (commit.files.isNotEmpty()) Text(l10n.t(Projects.checkoutFilesHeader), Modifier.padding(horizontal = 16.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)
        }
        items(commit.files, key = { it.path }) { f -> DiffFileRow(f) { open(f.path) }; HorizontalDivider() }
        CommitsLogic.mixedNote(commit, commits, dirty, l10n)?.let { note ->
            item {
                Text(note, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

/** One changed file: git's status letter, the path with its directory dimmed, and `+/−` or "binary". */
@Composable
internal fun DiffFileRow(file: ChangedFile, open: () -> Unit) {
    val semantic = LocalOrbitColors.current
    val letter = file.status.take(1).uppercase()
    val color = when (letter) { "A" -> semantic.success; "D" -> MaterialTheme.colorScheme.error; "M" -> semantic.needsYou
        "R" -> semantic.running; else -> MaterialTheme.colorScheme.onSurfaceVariant }
    Row(Modifier.fillMaxWidth().clickable(onClick = open).padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(letter, Modifier.width(14.dp), color = color, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.bodySmall)
        val dir = file.path.substringBeforeLast('/', "")
        Text(buildAnnotatedString {
            if (dir.isNotEmpty()) withStyle(SpanStyle(color = MaterialTheme.colorScheme.onSurfaceVariant)) { append("$dir/") }
            append(file.path.substringAfterLast('/'))
        }, Modifier.weight(1f), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
        if (file.binary) Text(LocalOrbitL10n.current.t(Projects.checkoutBinary), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        else Text(buildAnnotatedString {
            withStyle(SpanStyle(color = semantic.success)) { append("+${file.additions}") }
            withStyle(SpanStyle(color = MaterialTheme.colorScheme.error)) { append(" −${file.deletions}") }
        }, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
    }
}

/** One file's unified diff, coloured per line, git's file headers dropped, capped at 1,200 lines. */
@Composable
private fun DiffFileView(state: WorktreeState, file: ChangedFile) {
    val patch = state.diff.firstOrNull { it.string("path") == file.path }
    val text = patch?.string("patch")?.takeIf { it.isNotEmpty() }
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxSize().padding(12.dp)) {
        if (text != null) {
            val (lines, trimmed) = remember(text) { diffLines(text) }
            val semantic = LocalOrbitColors.current
            val error = MaterialTheme.colorScheme.error
            val secondary = MaterialTheme.colorScheme.onSurfaceVariant
            SelectionContainer { LazyColumn(Modifier.weight(1f, fill = false).testTag("worktree-diff")) {
                items(lines.chunked(32)) { chunk -> Text(buildAnnotatedString {
                    chunk.forEachIndexed { i, line ->
                        if (i > 0) append("\n")
                        withStyle(SpanStyle(color = when { line.startsWith("@@") -> secondary; line.startsWith("+") -> semantic.success
                            line.startsWith("-") -> error; else -> Color.Unspecified })) { append(line) }
                    }
                }, Modifier.horizontalScroll(rememberScrollState()), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, softWrap = false) }
            } }
            if (trimmed) Text(l10n.t(Projects.mergeRecoveryPreviewTrimmed), color = secondary, style = MaterialTheme.typography.bodySmall)
            else if (patch.string("truncated") == "true") Text(l10n.t(Projects.worktreeDiffTruncated), color = secondary, style = MaterialTheme.typography.bodySmall)
        } else Text(when {
            patch?.string("truncated") == "true" -> l10n.t(Projects.worktreeDiffTooLarge)
            state.diffLoading -> l10n.t(Sessions.consoleDiffLoading)
            state.diffRefreshing -> l10n.t(Sessions.consoleDiffRefreshing)
            else -> l10n.t(Sessions.consoleDiffNone)
        }, Modifier.fillMaxWidth().padding(top = 40.dp), color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.labelLarge, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    }
}

/** A unified diff's lines without git's file-header noise (web's `parseUnifiedDiff`), and whether the cap cut it. */
internal fun diffLines(patch: String, cap: Int = 1_200): Pair<List<String>, Boolean> {
    val noise = listOf("diff --git", "index ", "--- ", "+++ ", "new file", "deleted file", "old mode", "new mode", "similarity ", "rename ", "\\")
    val lines = patch.split('\n').filterNot { line -> noise.any { line.startsWith(it) } }
    return lines.take(cap) to (lines.size > cap)
}
