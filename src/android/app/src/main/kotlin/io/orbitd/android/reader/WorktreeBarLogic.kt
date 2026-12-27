package io.orbitd.android.reader

import io.orbitd.android.projects.RunSettings
import io.orbitd.android.core.cards.LandingPullRequest
import io.orbitd.android.core.cards.PullRequestStage
import io.orbitd.android.core.cards.PullRequestTone
import io.orbitd.android.core.protocol.SessionFacts
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.*

/** One changed file of a session's worktree, as `SessionDetail.changedFiles` carries it; binary when its counts are negative. */
internal data class ChangedFile(val path: String, val additions: Int, val deletions: Int, val status: String) {
    val binary: Boolean get() = additions < 0 || deletions < 0

    companion object {
        fun of(detail: JsonObject?): List<ChangedFile> = parse(detail?.get("changedFiles"))
        fun parse(value: JsonElement?): List<ChangedFile> = (value as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
            .mapNotNull { file -> file.string("path")?.let { ChangedFile(it, file.int("additions"), file.int("deletions"), file.string("status").orEmpty()) } }
        private fun JsonObject.int(key: String) = (get(key) as? JsonPrimitive)?.intOrNull ?: 0
    }
}

/**
 * The worktree bar's decisions — OrbitKit's `WorktreeBarLogic`, which mirrors web's `SessionOutputs`: the
 * view hands in the session's git state and lifecycle and draws whatever comes back.
 */
internal object WorktreeBarLogic {
    private val EN = OrbitL10n(UiLanguage.EN)

    enum class Mode { HIDDEN, NOT_ISOLATED, WORKTREE }

    /** No isolation → hidden; `shared-nogit` → the nudge; a worktree with a branch and a change (or an outcome to report) → the bar. */
    fun mode(isolationStatus: String?, branch: String?, changedFileCount: Int, mergeStatus: String? = null,
        commitStatus: String? = null, hasMergeRecovery: Boolean = false, hasCommitWork: Boolean = false): Mode {
        val iso = isolationStatus ?: return Mode.HIDDEN
        if (iso == "shared-nogit") return Mode.NOT_ISOLATED
        if (iso != "worktree" || branch == null) return Mode.HIDDEN
        val actionable = mergeStatus in setOf("pending", "conflict", "error") || commitStatus in setOf("pending", "error")
        return if (changedFileCount > 0 || hasCommitWork || actionable || hasMergeRecovery) Mode.WORKTREE else Mode.HIDDEN
    }

    /** What a session without a worktree (`shared-nogit`: it edits its workspace's folder directly) says above the composer. */
    enum class SharedFolder { HIDDEN, NOT_GIT, NO_BRANCH }

    /**
     * From the session's workspace record (web's `sharedFolderOf`): nothing once the workspace has answered the notice — worktree
     * isolation turned off, or git initialization queued; a repository git couldn't branch; else a folder that is not a repository,
     * which is also how an unknown reads (an older runner never probed the folder, or the record couldn't be read).
     */
    fun sharedFolder(workDirIsGit: Boolean?, autoInitGit: Boolean?, enableWorktree: Boolean?): SharedFolder = when {
        enableWorktree == false || autoInitGit == true -> SharedFolder.HIDDEN
        workDirIsGit == true -> SharedFolder.NO_BRANCH
        else -> SharedFolder.NOT_GIT
    }

    enum class Primary { NONE, COMMIT, MERGE }

    /** A dirty live tree commits and a clean one merges; an older runner (no `worktreeDirty`) goes by the lifecycle. Merge waits for the turn. */
    fun primary(worktreeDirty: Boolean?, committed: Boolean, turnActive: Boolean): Primary {
        val dirtyKnown = worktreeDirty != null
        val showCommit = dirtyKnown && worktreeDirty == true && !committed
        val mergeReady = if (dirtyKnown) !showCommit else committed
        return when { showCommit -> Primary.COMMIT; mergeReady && !turnActive -> Primary.MERGE; else -> Primary.NONE }
    }

    /**
     * Whether a turn is in flight: what holds Merge back and keeps Commit and the merge recovery's steps disabled (iOS
     * `WorktreeBarLogic.turnActive`, f759d743e). A queued turn counts as much as a running one — the server refuses to merge
     * or commit during either. So does a message on its way ([sending]): the send queues the turn before the record says
     * so, and a Merge pressed in that gap came back "wait for the current turn to finish before merging". A parked session
     * whose sub-agents still run is still writing to the worktree. An ended session holds nothing back.
     */
    fun turnActive(status: String?, runningSubagents: Int?, sending: Boolean): Boolean = when (status) {
        "PENDING", "RUNNING" -> true
        "AWAITING_INPUT", "INTERRUPTED" -> sending || (runningSubagents ?: 0) > 0
        else -> false
    }

    /**
     * Whether the runner finalized the worktree: what gates Commit versus Merge. With the session facts it is `released` (no runner
     * holds the session), or a queued turn with nothing yet running; without them (an older server) the status is not
     * RUNNING, AWAITING_INPUT or INTERRUPTED.
     */
    fun committed(detail: JsonObject, runStatus: String?): Boolean =
        SessionFacts.released(detail)?.let { it || SessionFacts.phase(detail) == "PENDING" }
            ?: (runStatus !in setOf("RUNNING", "AWAITING_INPUT", "INTERRUPTED"))

    /** The sub-agents still at work: the detail's `runningSubagents` ids, or the session list row's `runningSubagentCount`. */
    fun runningSubagents(detail: JsonObject): Int? =
        (detail["runningSubagents"] as? JsonArray)?.size ?: (detail["runningSubagentCount"] as? JsonPrimitive)?.intOrNull

    /** The agent's remembered target if still offered, else main, else master, else the first; null lets the runner detect it. */
    fun defaultTarget(targets: List<String>, agentDefaultTarget: String?): String? = when {
        agentDefaultTarget != null && agentDefaultTarget in targets -> agentDefaultTarget
        "main" in targets -> "main"
        "master" in targets -> "master"
        else -> targets.firstOrNull()
    }

    /** A real conflict can only be cleared by the agent rebasing; an `error` is a precondition a plain retry follows. */
    fun resolvable(mergeStatus: String?): Boolean = mergeStatus == "conflict"

    /** A name typed in the Merge into picker that no reported branch has, to offer as itself: the runner takes it from origin, or creates
     * it from main. Null for a name git refuses, or one of Orbit's per-session `orbit/` branches. OrbitKit's `typedTarget`. */
    fun typedTarget(query: String, targets: List<String>): String? =
        query.trim().takeIf { it !in targets && !it.startsWith("orbit/") && RunSettings.isBranchName(it) }

    fun conflictTarget(mergeTarget: String?, targets: List<String>, agentDefaultTarget: String?): String =
        mergeTarget ?: defaultTarget(targets, agentDefaultTarget) ?: "main"

    /**
     * A merge waiting on its pull request (`mergeStatus == "pull_request"`): GitHub refused the push to the target because of its
     * rules, so the runner opened a pull request (design §4.6). Not a failure (§11.2): the merge slot names the pull request's state
     * in one line and opens it. OrbitKit's `mergePullRequestLine`, web's `MergeButton`.
     */
    data class MergePullRequestLine(val label: String, val detail: String, val url: String?, val tone: PullRequestTone)

    fun mergePullRequestLine(pr: JsonObject?, target: String, l10n: OrbitL10n = EN): MergePullRequestLine {
        pr ?: return MergePullRequestLine(l10n.t(Sessions.consoleMergePrOpen), pullRequestFallback(target, l10n), null, PullRequestTone.BLUE)
        val card = LandingPullRequest.card(pr, target, l10n)
        val number = if (card.stage == PullRequestStage.MERGED) "" else (pr["number"] as? JsonPrimitive)?.intOrNull?.let { " #$it" }.orEmpty()
        return MergePullRequestLine(card.head + number + card.right?.let { " · $it" }.orEmpty(), card.detail,
            pr.string("url")?.takeIf { it.isNotEmpty() }, card.tone)
    }

    /** The notice a merge that opened a pull request reports: its headline and detail (web's merge-result notice). */
    fun mergePullRequestNotice(pr: JsonObject?, target: String, l10n: OrbitL10n = EN): Pair<String, String> =
        ((pr?.get("number") as? JsonPrimitive)?.intOrNull?.let { l10n.t(Sessions.consoleOpenedPrNumber, mapOf("number" to it.toString(), "target" to target)) }
            ?: l10n.t(Sessions.consoleOpenedPr, mapOf("target" to target))) to
            (pr?.let { LandingPullRequest.card(it, target, l10n).detail } ?: pullRequestFallback(target, l10n))

    private fun pullRequestFallback(target: String, l10n: OrbitL10n) = l10n.t(Sessions.consolePrRequired, mapOf("target" to target))

    /** The failed commit or merge in words, keeping the runner's raw git output (a phone has no hover tooltip). */
    fun failureMessage(mergeStatus: String?, mergeError: String?, commitStatus: String?, commitError: String?, l10n: OrbitL10n = EN): String? = when {
        commitStatus == "error" -> trimmed(commitError) ?: l10n.t(Projects.worktreeCommitFailedTryAgain)
        mergeStatus == "conflict" -> l10n.t(Projects.worktreeMergeConflictAborted) + (trimmed(mergeError)?.let { "\n$it" } ?: "")
        mergeStatus == "error" -> trimmed(mergeError) ?: l10n.t(Projects.worktreeMergeFailedTryAgain)
        else -> null
    }

    data class CommitFailure(val headline: String, val why: String, val gitOutput: String?)

    /** A failed commit as the person who pressed Commit needs it: what, why (the runner's own sentence first), and git's words. */
    fun commitFailure(commitStatus: String?, commitError: String?, commitResultMessage: String?, l10n: OrbitL10n = EN): CommitFailure? {
        if (commitStatus != "error") return null
        val raw = trimmed(commitError).orEmpty()
        val lockBusy = raw.contains("index.lock")
        val firstLine = raw.split("\n").map { it.trim() }.firstOrNull { it.isNotEmpty() }
        val why = trimmed(commitResultMessage)
            ?: (if (lockBusy) l10n.t(Projects.worktreeIndexLockBusy) else null)
            ?: firstLine ?: l10n.t(Projects.worktreeCommitFailedTryAgain)
        return CommitFailure(l10n.t(if (lockBusy) Projects.worktreeCommitBusy else Sessions.consoleCommitFailed), why,
            raw.takeIf { it.isNotEmpty() && it != why })
    }

    /** What "Resolve in session" asks the agent to do about a failed commit — word for word web's `resolveCommitPrompt`. */
    fun resolveCommitPrompt(branch: String, why: String): String =
        "The Commit button on the worktree bar could not commit this session's work. It said: \"$why\"\n\n" +
            "You're in this session's isolated git worktree, checked out on $branch. Find out what stopped" +
            " the commit and clear it: let a git command that is still running here finish; an index.lock" +
            " that no process has open was left behind by a git that died and is safe to remove. Then commit" +
            " the work on this branch with a message that describes it. Do not push."

    /** What "Resolve in session" asks about a merge conflict — web's `resolveMut` prompt. */
    fun resolveConflictPrompt(branch: String, target: String): String =
        "Rebase this branch onto the latest $target and resolve any conflicts.\n\n" +
            "You're in this session's isolated git worktree, checked out on $branch. " +
            "Run git rebase $target — it may stop on conflicts. For each, resolve every conflict " +
            "using your knowledge of the changes made on this branch, git add the resolved " +
            "files, then git rebase --continue, repeating until the rebase completes. Do not " +
            "push. Once the rebase finishes, the branch can be merged into $target cleanly from " +
            "the status bar above the composer."

    /**
     * A merge conflict laid out as web's conflict panel (board docs/mocks/merge-conflict-strip): a headline naming the
     * target, what happened, and the by-hand recipe as two steps — two because the branch is checked out in the
     * session's worktree and the target in the machine's checkout. git's own words stay behind "Show git output".
     */
    data class MergeConflict(val headline: String, val why: String, val steps: List<Step>, val gitOutput: String?) {
        data class Step(val place: String, val command: String)
    }

    fun mergeConflict(mergeStatus: String?, mergeError: String?, mergeTarget: String?, branch: String, l10n: OrbitL10n = EN): MergeConflict? {
        if (mergeStatus != "conflict") return null
        val target = trimmed(mergeTarget) ?: "main"
        return MergeConflict(l10n.t(Sessions.consoleMergeConflictWith, mapOf("target" to target)),
            l10n.t(Sessions.consoleMergeConflictAborted) + " " +
                l10n.t(Sessions.consoleMergeConflictUse, mapOf("action" to l10n.t(Common.resolveInSession))),
            listOf(MergeConflict.Step(l10n.t(Sessions.consoleMergeConflictInWorktree), "git rebase $target"),
                MergeConflict.Step(l10n.t(Sessions.consoleMergeConflictInRepo), "git merge --ff-only $branch")),
            trimmed(mergeError))
    }

    /** Whether the file list is ahead of the stored patches, so a live session asks its runner for a fresh diff. */
    fun shouldRefreshDiff(isLive: Boolean, changedFiles: List<ChangedFile>, patches: List<JsonObject>): Boolean {
        if (!isLive) return false
        val ready = patches.mapNotNull { patch ->
            val path = patch.string("path") ?: return@mapNotNull null
            if (patch.string("truncated") == "true") path else patch.string("patch")?.takeIf { it.isNotEmpty() }?.let { path }
        }.toSet()
        return changedFiles.any { !it.binary && it.path !in ready }
    }

    /** `orbit/<slug>-<hash>` as (prefix, slug, hash), for a label that dims the parts nobody reads first; null for any other shape. */
    fun branchParts(branch: String): Triple<String, String, String>? {
        if (!branch.startsWith("orbit/")) return null
        val rest = branch.removePrefix("orbit/")
        if (rest.length < 8) return null
        val hash = rest.takeLast(7)
        if (hash[0] != '-' || !hash.drop(1).all { it in "0123456789abcdef" }) return null
        val slug = rest.dropLast(7).ifEmpty { return null }
        return Triple("orbit/", slug, hash)
    }

    /** A06-8 (iOS 621e62f0b): a coordinator's work lands on its project's integration line, so that is the branch it shows. */
    fun displayBranch(detail: JsonObject, branch: String): String {
        val role = (detail["projectMembership"] as? JsonObject)?.string("role")
        return if (role == "COORDINATOR") detail.string("projectIntegrationRef")?.ifEmpty { null } ?: branch else branch
    }

    /** The merge button's target: the server-resolved one (an explicit choice, the project's line, the default), then the local default. */
    fun mergeTarget(detail: JsonObject): String? {
        val targets = (detail["mergeTargets"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
        return detail.string("mergeTarget")?.ifEmpty { null } ?: defaultTarget(targets, (detail["agent"] as? JsonObject)?.string("defaultMergeTarget"))
    }

    private fun trimmed(value: String?) = value?.trim()?.ifEmpty { null }
}

/**
 * The words of the notice for a session without a worktree, of its Initialize git… confirmation and of its actions' toasts: web's
 * `SharedFolderNotice` and `InitializeGitSteps`, and `WorkspaceView`'s `askEnableIsolation`, `enableIsoMut` and `keepSharedMut`,
 * word for word (SharedFolderCopyParityTest).
 */
internal open class SharedFolderWords(val l10n: OrbitL10n) {
    /** The headline either side of its folder, which the view sets in monospace; an unknown folder is said in words. */
    fun headline(notice: WorktreeBarLogic.SharedFolder, path: String?): Triple<String, String, String> {
        val noBranch = notice == WorktreeBarLogic.SharedFolder.NO_BRANCH
        if (path == null) return Triple("", l10n.t(if (noBranch) Sessions.consoleSharedFolderNoBranchHere else Sessions.consoleSharedFolderNotGitHere), "")
        val parts = l10n.segments(if (noBranch) Sessions.consoleSharedFolderNoBranch else Sessions.consoleSharedFolderNotGit, mapOf("folder" to path))
        val at = parts.indexOfFirst { it is io.orbitd.android.core.i18n.Segment.Tag }.takeIf { it >= 0 }
            ?: return Triple(parts.joinToString("") { it.plainText() }, "", "")
        return Triple(parts.take(at).joinToString("") { it.plainText() }, parts[at].plainText(), parts.drop(at + 1).joinToString("") { it.plainText() })
    }

    val NOT_GIT_DETAIL get() = l10n.t(Sessions.consoleSharedFolderNotGitDetail)
    val NO_BRANCH_DETAIL get() = l10n.t(Sessions.consoleSharedFolderNoBranchDetail)
    val INITIALIZE get() = l10n.t(Sessions.consoleSharedFolderInitialize)
    /** The ✕ aloud: on a folder that is not a repository it turns worktree isolation off for the workspace; on a repository, it only hides. */
    val KEEP_PLAIN get() = l10n.t(Sessions.consoleSharedFolderKeep)
    val HIDE_HERE get() = l10n.t(Sessions.consoleSharedFolderHide)

    val CONFIRM_TITLE get() = l10n.t(Sessions.consoleSharedFolderConfirmTitle)
    val CONFIRM get() = l10n.t(Sessions.consoleSharedFolderConfirm)
    fun confirmLead(workspace: String?) =
        workspace?.let { l10n.t(Sessions.consoleSharedFolderWillIn, mapOf("workspace" to it)) } ?: l10n.t(Sessions.consoleSharedFolderWillHere)
    /** The runner's `initGitRepo`, step by step. */
    val confirmSteps get() = listOf(Sessions.consoleSharedFolderStepInit, Sessions.consoleSharedFolderStepIgnore, Sessions.consoleSharedFolderStepCommit)
        .map { l10n.t(it) }
    val CONFIRM_AFTER get() = l10n.t(Sessions.consoleSharedFolderAfter)

    val GIT_QUEUED get() = l10n.t(Sessions.consoleSharedFolderGitQueued)
    val GIT_FAILED get() = l10n.t(Sessions.consoleSharedFolderGitFailed)
    fun isolationOff(workspace: String?) =
        workspace?.let { l10n.t(Sessions.consoleSharedFolderIsolationOff, mapOf("workspace" to it)) } ?: l10n.t(Sessions.consoleSharedFolderIsolationOffHere)
    val ISOLATION_OFF_DETAIL get() = l10n.t(Sessions.consoleSharedFolderIsolationOffDetail)
    val UNDO get() = l10n.t(Sessions.consoleSharedFolderUndoLabel)
    val OFF_FAILED get() = l10n.t(Sessions.consoleSharedFolderOffFailed)
    val ON_FAILED get() = l10n.t(Sessions.consoleSharedFolderOnFailed)
}

/**
 * The words of the notice for a session without a worktree, of its Initialize git… confirmation and of its actions' toasts: web's
 * `SharedFolderNotice` and `InitializeGitSteps`, and `WorkspaceView`'s `askEnableIsolation`, `enableIsoMut` and `keepSharedMut`,
 * word for word (SharedFolderCopyParityTest) — in English here, and in the reader's language through [SharedFolderWords].
 */
internal object SharedFolderCopy : SharedFolderWords(OrbitL10n(UiLanguage.EN))

/** Why a current-worktree file can't be shown, and whether trying again can help (OrbitKit `WorktreeFileFailure`). */
internal data class WorktreeFileFailure(val title: String, val detail: String, val canRetry: Boolean) {
    companion object {
        private val EN = OrbitL10n(UiLanguage.EN)
        private fun of(title: String, detail: String, canRetry: Boolean, l10n: OrbitL10n) = WorktreeFileFailure(l10n.t(title), l10n.t(detail), canRetry)

        val deleted get() = deleted(EN)
        fun deleted(l10n: OrbitL10n) = of(Projects.worktreeFileDeleted, Projects.worktreeFileDeletedDetail, false, l10n)
        val invalidImage get() = invalidImage(EN)
        fun invalidImage(l10n: OrbitL10n) = of(Projects.worktreeFileImageUnreadable, Projects.worktreeFileImageUnreadableDetail, true, l10n)
        private fun timedOut(l10n: OrbitL10n) = of(Projects.worktreeFileTimedOut, Projects.worktreeFileTimedOutDetail, true, l10n)

        fun from(error: Throwable, l10n: OrbitL10n = EN): WorktreeFileFailure = when ((error as? io.orbitd.android.core.net.ApiError)?.status) {
            404 -> of(Projects.worktreeFileNotFound, Projects.worktreeFileNotFoundDetail, true, l10n)
            413 -> of(Projects.worktreeFileTooLarge, Projects.worktreeFileTooLargeDetail, false, l10n)
            503 -> of(Projects.worktreeFileRunnerUnavailable, Projects.worktreeFileRunnerUnavailableDetail, true, l10n)
            504 -> timedOut(l10n)
            400, 403 -> WorktreeFileFailure(l10n.t(Projects.worktreeFileUnavailable), failureReason(error, l10n), false)
            else -> if (error is java.net.SocketTimeoutException || error.cause is java.net.SocketTimeoutException) timedOut(l10n)
                else WorktreeFileFailure(l10n.t(Projects.worktreeFileCouldntLoad), failureReason(error, l10n), true)
        }

        /** The server's own words when it gave some, else what kind of failure it was (iOS `APIClient.failureReason`). */
        fun failureReason(error: Throwable, l10n: OrbitL10n = EN): String = when (error) {
            is io.orbitd.android.core.net.ApiError -> error.messages.joinToString("\n").ifEmpty { null }
                ?: if (error.status == 401) l10n.t(Projects.worktreeFileSignedOut)
                else l10n.t(Sessions.approvalPressServerReturned, mapOf("status" to error.status))
            is io.orbitd.android.core.net.NetworkException -> l10n.t(Sessions.composerConnectionDropped)
            else -> l10n.t(Sessions.composerReplyUnreadable)
        }
    }
}
