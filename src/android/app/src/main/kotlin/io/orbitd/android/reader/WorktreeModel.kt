package io.orbitd.android.reader

import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.directory.DirectoryApi
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastMergeConflict
import io.orbitd.android.toast.ToastTone
import io.orbitd.android.toast.ToastUndo
import io.orbitd.android.toast.toastTitle
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import java.util.UUID

/** An outcome of a worktree action (iOS `ToastRequest`). The app's toast says it, naming this session, and an
 * operation's [key] makes its progress and its result one toast (A05-4). */
internal data class WorktreeNotice(val message: String, val detail: String? = null, val tone: ToastTone = ToastTone.SUCCESS,
    val key: String? = null, val inProgress: Boolean = false, val mergeConflict: ToastMergeConflict? = null)

internal data class WorktreeState(val detail: JsonObject? = null, val busy: Boolean = false,
    val diff: List<JsonObject> = emptyList(), val diffLoading: Boolean = false, val diffRefreshing: Boolean = false,
    /** The session's workspace, read for the notice of a session without a worktree. */
    val workspace: JsonObject? = null)

internal data class BranchCommit(
    val sha: String,
    val subject: String,
    val body: String?,
    val committedAt: String,
    val savedBy: String?,
    val files: List<ChangedFile>,
    val filesTruncated: Boolean,
) {
    companion object {
        /** An empty array means no commits yet; null means the runner did not report them. */
        fun of(detail: JsonObject): List<BranchCommit>? = parse(detail["branchCommits"])

        /** The same shape on a main checkout snapshot's `commits`. */
        fun parse(value: JsonElement?): List<BranchCommit>? =
            (value as? JsonArray)?.filterIsInstance<JsonObject>()?.mapNotNull { commit ->
                val sha = commit.string("sha") ?: return@mapNotNull null
                BranchCommit(sha, commit.string("subject").orEmpty(), commit.string("body"),
                    commit.string("committedAt").orEmpty(), commit.string("savedBy"),
                    ChangedFile.parse(commit["files"]), (commit["filesTruncated"] as? JsonPrimitive)?.booleanOrNull == true)
            }
    }
}

/**
 * The worktree bar for one session (iOS `WorktreeModel`): the session detail behind the bar, polled while
 * an outcome is pending (3 s) or the session is live (5 s), the lazily read per-file diffs, and the commit /
 * merge / adopt / resolve-in-session actions with their shared busy flag. A request the server accepted is
 * followed to its result, which the bar then says. A session without a worktree reads its workspace instead,
 * whose answer to the notice — Initialize git…, or ✕ — this changes.
 */
internal class WorktreeModel(private val api: DirectoryApi, private val id: String, private val scope: CoroutineScope) {
    private val mutable = MutableStateFlow(WorktreeState())
    val state = mutable.asStateFlow()
    /** The reader's language, for the toasts this model says; the worktree bar that draws it sets it. */
    @Volatile var l10n: OrbitL10n = ENGLISH_WORDS
    private val folder get() = SharedFolderWords(l10n)
    private var followed: String? = null
    private var accepts = 0
    private var diffGeneration = 0

    /** A read the realtime store made; taken unless this bar is waiting on its own request's answer. */
    fun offer(detail: JsonObject) {
        if (mutable.value.busy || followed != null) return
        adopt(detail, follow = false)
    }

    /** Best effort: a failed read keeps the last snapshot, so a blip doesn't blank the bar. */
    suspend fun loadDetail() {
        val acceptedBefore = accepts
        val next = try { api.objectRead(listOf("sessions", id)) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { return }
        // A read already in flight when a request was accepted can carry the status from before it.
        adopt(next, follow = acceptedBefore == accepts)
    }

    private fun adopt(next: JsonObject, follow: Boolean) {
        val old = mutable.value.detail
        mutable.update { it.copy(detail = next) }
        surfaceRetry(old, next)
        if (follow) followed?.let { kind -> resultNotice(kind, next, l10n)?.let { followed = null; say(it) } }
    }

    private var afterRepair = 0

    /**
     * The bar's own cadence for a state no event announces (docs/list-freshness-design.md §4, R3): a merge or commit pending is read
     * every 3 s, a repair session working on the merge recovery, and a few reads past its stop (the server queues its check just
     * after), every 5 s. Null when nothing is in flight: the bar then follows the store's snapshot reads ([offer]) and the page poll's
     * safety read, and the poll stops with the Activity (`PagePoll`), as every page's does. Asked once after each read.
     */
    fun inFlightMs(): Long? {
        val d = mutable.value.detail
        val pending = d?.string("mergeStatus") == "pending" || d?.string("commitStatus") == "pending"
        val repairing = d?.let { MergeRecovery.repair(it) }?.running == true
        val checking = d?.let { MergeRecovery.checking(it) } == true
        afterRepair = if (repairing) 3 else if (checking) 0 else maxOf(0, afterRepair - 1)
        return when {
            pending -> 3_000L
            repairing || checking || afterRepair > 0 -> 5_000L
            else -> null
        }
    }

    fun commit() = act {
        try { api.mutate(listOf("sessions", id, "commit")) }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { say(failure(l10n.t(Sessions.consoleCommitStartFailed), error, "commit", l10n)); return@act }
        accepted("commit")
    }

    fun merge(target: String?) = act {
        try { api.mutate(listOf("sessions", id, "merge"), body = buildJsonObject { target?.let { put("targetBranch", it) } }) }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { say(failure(target?.let { l10n.t(Sessions.consoleMergeStartFailedInto, mapOf("target" to it)) }
            ?: l10n.t(Sessions.consoleMergeStartFailed), error, "merge", l10n)); return@act }
        accepted("merge")
    }

    /** Re-point the session at the branch its worktree is really on, after an in-worktree `git checkout -b`. */
    fun adoptBranch() = act {
        try { api.mutate(listOf("sessions", id, "adopt-branch")) }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { say(failure(l10n.t(Sessions.consoleTrackFailed), error, l10n = l10n)); return@act }
        say(WorktreeNotice(l10n.t(Projects.worktreeNowTracking)))
        loadDetail()
    }

    /** Close a failed merge's section (its ✕): gone at once, and the server clears the stored failure so it stays closed on every
     * client. Nothing in git changes. A refusal puts it back and says why. */
    fun dismissMergeFailure() = act {
        val before = mutable.value.detail
        before?.let { d -> mutable.update { it.copy(detail = JsonObject(d - "mergeStatus" - "mergeError")) } }
        try { api.mutate(listOf("sessions", id, "merge-failure", "dismiss")) }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) {
            before?.let { d -> mutable.update { it.copy(detail = d) } }
            say(failure(l10n.t(Sessions.consoleDismissMergeFailed), error, l10n = l10n)); return@act
        }
        loadDetail()
    }

    /** One step of a merge held for target recovery: check again (`preview`), push the reviewed candidate, sync local. */
    fun recoverMerge(action: String, previewId: String?, target: String) = act {
        try {
            api.mutate(listOf("sessions", id, "merge"), body = buildJsonObject {
                put("targetBranch", target); put("recoveryAction", action); previewId?.let { put("previewId", it) }
            })
        } catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { say(failure(l10n.t(Projects.worktreeRecoveryStartFailed), error, l10n = l10n)); return@act }
        // A preview only checks again, and the review shows what it found; every other step is followed to its result.
        if (action != "preview") { followed = "merge"; accepts++ }
        loadDetail()
    }

    /** A repair session for the recovery — to resolve it, or to prepare a PR candidate — opened once it exists. */
    fun repairRecovery(preparePR: Boolean, opened: (String) -> Unit) = act {
        val created = try { api.mutate(listOf("sessions", id, "merge-repair"), body = buildJsonObject { put("preparePR", preparePR) }) }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { say(failure(l10n.t(Sessions.consoleRepairFailed), error, l10n = l10n)); return@act }
        loadDetail()
        runCatching { io.orbitd.android.core.protocol.Wire.json.parseToJsonElement(created.decodeToString()).jsonObject.string("id") }.getOrNull()
            ?.let { withContext(Dispatchers.Main) { opened(it) } }
    }

    /** Hand a conflicted merge to the session's own agent, which has the context for its changes. */
    fun resolveInSession(branch: String, target: String) = resume(WorktreeBarLogic.resolveConflictPrompt(branch, target),
        Projects.worktreeResumingToResolve, Sessions.consoleConflictFailed)

    /** Hand a failed commit to the session: its agent can see what refused it and clear it. */
    fun resolveCommitInSession(branch: String, why: String) = resume(WorktreeBarLogic.resolveCommitPrompt(branch, why),
        Sessions.consoleCommitHanded, Sessions.consoleCommitHandFailed)

    private fun resume(content: String, done: String, failed: String) = act {
        try {
            api.mutate(listOf("sessions", id, "resume"), body = buildJsonObject {
                put("clientTurnId", UUID.randomUUID().toString()); put("content", content); put("kind", "message")
            })
        } catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { say(failure(l10n.t(failed), error, l10n = l10n)); return@act }
        say(WorktreeNotice(l10n.t(done), tone = ToastTone.INFO))
        loadDetail()
    }

    /** The session's workspace: its folder, whether that is a repository, and whether it has answered the notice. Best effort, as the
     * detail is: a failed read keeps what the notice had. */
    suspend fun loadWorkspace(workspaceId: String) {
        val next = try { api.objectRead(listOf("workspaces", workspaceId)) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { return }
        mutable.update { it.copy(workspace = next) }
    }

    /** Initialize git… confirmed: the runner `git init`s the folder when the workspace's next session starts, and the notice, answered,
     * goes (web's `enableIsoMut`). */
    fun initializeGit(workspaceId: String) = act {
        try { api.mutate(listOf("workspaces", workspaceId), HttpMethod.PATCH, buildJsonObject { put("autoInitGit", true) }) }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { tell(workspaceId, failure(folder.GIT_FAILED, error, "init-git", l10n)); return@act }
        tell(workspaceId, WorktreeNotice(folder.GIT_QUEUED, mutable.value.workspace?.string("workDir"), key = "init-git"))
        loadWorkspace(workspaceId)
    }

    /** ✕ on a folder that is not a repository keeps it a plain folder: the workspace's worktree isolation goes off — its sessions edit
     * the folder directly already — so none of them raises the notice again. The toast's Undo turns it back on (web's `keepSharedMut`). */
    fun keepShared(workspaceId: String) = act { setWorktree(workspaceId, on = false) }

    private suspend fun setWorktree(workspaceId: String, on: Boolean) {
        try { api.mutate(listOf("workspaces", workspaceId), HttpMethod.PATCH, buildJsonObject { put("enableWorktree", on) }) }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) {
            tell(workspaceId, failure(if (on) folder.ON_FAILED else folder.OFF_FAILED, error, "keep-shared", l10n))
            return
        }
        if (!on) tell(workspaceId, WorktreeNotice(folder.isolationOff(mutable.value.workspace?.string("name")),
            folder.ISOLATION_OFF_DETAIL, ToastTone.NEUTRAL, key = "keep-shared"),
            ToastUndo(folder.UNDO) { scope.launch { setWorktree(workspaceId, on = true) } })
        loadWorkspace(workspaceId)
    }

    /** Current-worktree bytes, never kept: reopening or retrying a preview reads the file as it is now. */
    suspend fun readFile(path: String): ByteArray = api.bytes(listOf("sessions", id, "worktree-file"), listOf("path" to path))

    /** The per-file patches, and for a live session whose file list is ahead of them, a refresh the runner answers within ~16 s. */
    suspend fun loadDiff(isLive: Boolean) {
        val generation = ++diffGeneration
        mutable.update { it.copy(diffLoading = true, diffRefreshing = false) }
        try {
            val patches = try { readPatches() } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { return }
            if (generation != diffGeneration) return
            mutable.update { it.copy(diff = patches) }
            if (!refreshNeeded(isLive)) return
            mutable.update { it.copy(diffLoading = false, diffRefreshing = true) }
            try { api.mutate(listOf("sessions", id, "diff", "refresh")) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) {}
            repeat(8) {
                delay(2_000)
                if (generation != diffGeneration) return
                val next = try { readPatches() } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { return@repeat }
                if (generation != diffGeneration) return
                mutable.update { it.copy(diff = next) }
                loadDetail()
                if (!refreshNeeded(isLive)) return
            }
        } finally {
            if (generation == diffGeneration) mutable.update { it.copy(diffLoading = false, diffRefreshing = false) }
        }
    }

    private suspend fun readPatches() = (api.objectRead(listOf("sessions", id, "diff"))["patches"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
    private fun refreshNeeded(isLive: Boolean) = WorktreeBarLogic.shouldRefreshDiff(isLive, ChangedFile.of(mutable.value.detail), mutable.value.diff)

    private fun act(block: suspend () -> Unit) {
        if (mutable.value.busy) return
        mutable.update { it.copy(busy = true) }
        scope.launch { try { block() } finally { mutable.update { it.copy(busy = false) } } }
    }

    private suspend fun accepted(kind: String) {
        followed = kind
        accepts++
        // Reflect the pending state at once; the poll then follows the runner's answer.
        loadDetail()
    }

    /** The toast names this session and opens it; one operation of one session is one toast. */
    private fun say(notice: WorktreeNotice) {
        OrbitToasts.show(notice.message, toastTitle(mutable.value.detail?.string("title")), id, notice.detail, notice.tone,
            mergeConflict = notice.mergeConflict, key = notice.key?.let { "$it:${ObjectId.canonical(id) ?: id}" }, inProgress = notice.inProgress)
    }

    /** A workspace's outcome, as web says it: about the workspace, so it names no session; one operation on it is one toast. */
    private fun tell(workspaceId: String, notice: WorktreeNotice, undo: ToastUndo? = null) {
        OrbitToasts.show(notice.message, detail = notice.detail, tone = notice.tone, key = notice.key?.let { "$it:$workspaceId" }, undo = undo)
    }

    /** A failed merge or commit picked up again: say it is under way until its result takes the place. */
    private fun surfaceRetry(old: JsonObject?, new: JsonObject) {
        old ?: return
        if (old.string("mergeStatus") in setOf("conflict", "error") && new.string("mergeStatus") == "pending")
            say(WorktreeNotice(l10n.t(Projects.mergePageMerging, mapOf("branch" to (new.string("mergeTarget") ?: "main"))), tone = ToastTone.INFO, key = "merge", inProgress = true))
        else if (old.string("commitStatus") == "error" && new.string("commitStatus") == "pending")
            say(WorktreeNotice(l10n.t(Projects.worktreeCommittingChanges), tone = ToastTone.INFO, key = "commit", inProgress = true))
    }

    companion object {
        private val ENGLISH_WORDS = OrbitL10n(UiLanguage.EN)

        /** What the runner answered a merge or commit with, as web's notices say it; null while there is nothing to report. */
        fun resultNotice(kind: String, detail: JsonObject, l10n: OrbitL10n = ENGLISH_WORDS): WorktreeNotice? {
            val trimmed = { key: String -> detail.string(key)?.trim()?.ifEmpty { null } }
            if (kind == "merge") {
                (detail["mergeRecovery"] as? JsonObject)?.let { MergeRecovery.of(it) }?.let {
                    return WorktreeNotice(it.title, tone = if (it.code == "READY") ToastTone.INFO else ToastTone.WARNING, key = "merge")
                }
                val target = detail.string("mergeTarget") ?: "main"
                return when (detail.string("mergeStatus")) {
                    "merged" -> WorktreeNotice(l10n.t(Sessions.consoleMergedInto, mapOf("target" to target)), key = "merge")
                    // GitHub refused the push to the target, so the runner opened a pull request (design §4.6).
                    "pull_request" -> WorktreeBarLogic.mergePullRequestNotice(detail["mergePullRequest"] as? JsonObject, target, l10n)
                        .let { (headline, why) -> WorktreeNotice(headline, why, ToastTone.NEUTRAL, key = "merge") }
                    "conflict" -> {
                        // The same branch and target the bar's Resolve in session hands the session.
                        val onto = WorktreeBarLogic.conflictTarget(detail.string("mergeTarget"),
                            (detail["mergeTargets"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull },
                            (detail["agent"] as? JsonObject)?.string("defaultMergeTarget"))
                        WorktreeNotice(l10n.t(Sessions.consoleMergeFailed, mapOf("target" to onto)), trimmed("mergeError"), ToastTone.ERROR, key = "merge",
                            mergeConflict = detail.string("branch")?.let { ToastMergeConflict(it, onto) })
                    }
                    "error" -> WorktreeNotice(l10n.t(Sessions.consoleMergeFailed, mapOf("target" to target)), trimmed("mergeError"), ToastTone.ERROR, key = "merge")
                    else -> null
                }
            }
            return when (detail.string("commitStatus")) {
                "error" -> WorktreeNotice(l10n.t(Sessions.consoleCommitFailed), WorktreeBarLogic.commitFailure(detail.string("commitStatus"),
                    detail.string("commitError"), detail.string("commitResultMessage"), l10n)?.why, ToastTone.ERROR, key = "commit")
                "committed" -> WorktreeNotice(l10n.t(Sessions.consoleChangesCommitted), trimmed("commitResultMessage"), key = "commit")
                "nochange" -> WorktreeNotice(l10n.t(Sessions.consoleNothingToCommit), trimmed("commitResultMessage"), ToastTone.NEUTRAL, key = "commit")
                else -> null
            }
        }

        /** A failed action: the attempt as the headline, the server's own words under it. */
        fun failure(headline: String, error: Throwable, key: String? = null, l10n: OrbitL10n = ENGLISH_WORDS) = WorktreeNotice(headline, when (error) {
            is ApiError -> if (error.status == 401) l10n.t(Sessions.listSessionExpired) else error.messages.joinToString("\n").ifEmpty { null }
                ?: ((error.body as? JsonObject)?.get("error") as? JsonPrimitive)?.contentOrNull
            else -> l10n.t(Projects.checkoutCheckConnection)
        }, ToastTone.ERROR, key = key)
    }
}
