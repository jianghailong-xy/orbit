package io.orbitd.android.reader

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/** English, for the server-facing words and the tests that read them. */
private val EN = OrbitL10n(UiLanguage.EN)

/**
 * Main checkout Git (docs/main-checkout-git-contract.md, boards docs/mocks/main-checkout-git 01–04): the shapes the
 * Android client reads and sends, and the copy it draws, ported from `src/shared/src/mainCheckoutGit.ts` so the
 * card, the bar, the review sheet, the result lines and the isolation dialogs say what web says. The words are the catalog's
 * `projects.checkout…` / `projects.worktreeIsolation…`, in the reader's language through each function's [OrbitL10n] (English by
 * default); the prompts put in the composer and the default commit message stay English, as web's do.
 * `MainCheckoutTest` holds this to `main-checkout-git.fixture.json`.
 */
internal object MainCheckout {
    const val CAPABILITY = "main-checkout-git/v1"
    const val NOTICE_CHANGED = "main-checkout-changed"
    const val NOTICE_RESULT = "main-checkout-action-result"
    /** The transcript row types the two notices become ([EngineReading]). */
    const val ROW_CARD = "main_checkout_card"
    const val ROW_RESULT = "main_checkout_result"
    const val FILE_LIMIT = 200
    const val CARD_VISIBLE_FILES = 8
    const val DIFF_PATHS_MAX = 20
    /** The most commits a snapshot lists (`MAIN_CHECKOUT_COMMITS_MAX`). */
    const val COMMITS_MAX = 20
    /** The states that block every merge into the checkout (apiserver `isBlockingRepoState`). */
    val BLOCKING_STATES = setOf("unmerged", "merge", "rebase", "cherry-pick", "revert")

    /** One changed path as a card or a snapshot lists it. Binary files carry no counts. */
    data class File(val path: String, val status: String, val additions: Int? = null, val deletions: Int? = null,
        val binary: Boolean = false, val untracked: Boolean = false)

    /** A `main-checkout-changed` notice: the card (board 01). */
    data class ChangedNotice(val root: String, val branch: String?, val files: List<File>, val fileCount: Int, val truncated: Boolean,
        val fingerprint: String)

    /** What `GET /workspaces/:id/main-checkout` answers (§10.4), or a bar's counts read from the workspace's heartbeat entry. */
    data class Snapshot(val root: String, val branch: String?, val head: String?, val state: String, val upstream: String?,
        val ahead: Int, val behind: Int, val files: List<File>, val fileCount: Int, val truncated: Boolean, val fingerprint: String,
        val checkedAt: String?,
        /** `upstream..HEAD`, newest first, at most [COMMITS_MAX]. Null: no upstream, a detached HEAD, or an older runner. */
        val commits: List<BranchCommit>? = null, val commitsTruncated: Boolean = false)

    data class ManagedBranch(val projectId: String, val projectTitle: String, val role: String)

    data class View(val snapshot: Snapshot, val diffs: List<JsonObject>, val actionsSupported: Boolean, val managedBranch: ManagedBranch?,
        val inFlight: Pair<String, String>?, val discardSupported: Boolean = false)

    /** One action outcome (§6). */
    data class Result(val requestId: String, val kind: String, val root: String, val status: String, val code: String? = null,
        val branch: String? = null, val fileCount: Int? = null, val remaining: Int? = null, val rescueBranch: String? = null,
        val head: String? = null, val subject: String? = null, val upstream: String? = null, val remoteBefore: String? = null,
        val remoteAfter: String? = null, val targetSessionId: String? = null, val targetBranch: String? = null,
        val paths: List<String> = emptyList(), val state: String? = null, val ahead: Int? = null, val behind: Int? = null,
        val gitMessage: String? = null, val runnerName: String? = null, val minutes: Int? = null,
        /** GIT_IDENTITY_MISSING: what git already has for `root`; the form starts with these and nothing else. */
        val identityName: String? = null, val identityEmail: String? = null,
        /** BRANCH_HELD: the landing that holds the branch (no title when it is another member's private work), and its end time. */
        val heldForTitle: String? = null, val heldForPrivate: Boolean = false, val heldUntil: String? = null)

    /** A GIT_IDENTITY_MISSING notice's `retry`: the refused request minus its requestId, sent again once set_identity is done. */
    data class Retry(val kind: String, val root: String, val fingerprint: String, val files: List<String>? = null,
        val message: String? = null, val targetSessionId: String? = null)

    // -----------------------------------------------------------------------------------------------------------
    // Reading the wire.

    private fun JsonObject.str(key: String) = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun JsonObject.int(key: String) = (get(key) as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
    private fun JsonObject.bool(key: String) = (get(key) as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull == true
    private fun JsonObject.objs(key: String) = (get(key) as? JsonArray).orEmpty().filterIsInstance<JsonObject>()

    fun file(o: JsonObject): File? = o.str("path")?.let {
        File(it, o.str("status") ?: "M", o.int("additions"), o.int("deletions"), o.bool("binary"), o.bool("untracked"))
    }

    fun changedNotice(fields: JsonObject): ChangedNotice? {
        if (fields.str("noticeKind") != NOTICE_CHANGED) return null
        val root = fields.str("root") ?: return null
        val files = fields.objs("files").mapNotNull(::file)
        return ChangedNotice(root, fields.str("branch"), files, fields.int("fileCount") ?: files.size, fields.bool("truncated"),
            fields.str("fingerprint").orEmpty())
    }

    fun result(o: JsonObject?): Result? {
        o ?: return null
        val kind = o.str("kind") ?: return null
        return Result(o.str("requestId").orEmpty(), kind, o.str("root").orEmpty(), o.str("status") ?: return null, o.str("code"),
            o.str("branch"), o.int("fileCount"), o.int("remaining"), o.str("rescueBranch"), o.str("head"), o.str("subject"), o.str("upstream"),
            o.str("remoteBefore"), o.str("remoteAfter"), o.str("targetSessionId"), o.str("targetBranch"),
            (o["paths"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }, o.str("state"), o.int("ahead"),
            o.int("behind"), o.str("gitMessage"), o.str("runnerName"), o.int("minutes"), o.str("identityName"), o.str("identityEmail"),
            (o["heldFor"] as? JsonObject)?.str("title"), (o["heldFor"] as? JsonObject)?.bool("private") == true, o.str("heldUntil"))
    }

    /** A result notice's `retry` (GIT_IDENTITY_MISSING only); null from an older server. */
    fun retryOf(fields: JsonObject): Retry? {
        val o = fields["retry"] as? JsonObject ?: return null
        return Retry(o.str("kind") ?: return null, o.str("root") ?: return null, o.str("fingerprint") ?: return null,
            (o["files"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }, o.str("message"), o.str("targetSessionId"))
    }

    /** A `main-checkout-action-result` notice's result. */
    fun resultNotice(fields: JsonObject): Result? =
        if (fields.str("noticeKind") != NOTICE_RESULT) null else result(fields["result"] as? JsonObject)

    fun snapshot(o: JsonObject): Snapshot? {
        val root = o.str("root") ?: return null
        val files = o.objs("files").mapNotNull(::file)
        return Snapshot(root, o.str("branch"), o.str("head"), o.str("state") ?: "clean", o.str("upstream"), o.int("ahead") ?: 0,
            o.int("behind") ?: 0, files, o.int("fileCount") ?: files.size, o.bool("truncated"), o.str("fingerprint").orEmpty(), o.str("checkedAt"),
            BranchCommit.parse(o["commits"])?.take(COMMITS_MAX), o.bool("commitsTruncated"))
    }

    fun view(o: JsonObject): View? {
        val snapshot = (o["snapshot"] as? JsonObject)?.let(::snapshot) ?: return null
        val managed = (o["managedBranch"] as? JsonObject)?.let { m ->
            m.str("projectTitle")?.let { ManagedBranch(m.str("projectId").orEmpty(), it, m.str("role").orEmpty()) }
        }
        val inFlight = (o["inFlight"] as? JsonObject)?.let { f -> f.str("requestId")?.let { it to f.str("kind").orEmpty() } }
        return View(snapshot, o.objs("diffs"), o.bool("actionsSupported"), managed, inFlight, o.bool("discardSupported"))
    }

    // -----------------------------------------------------------------------------------------------------------
    // The bar (board 01⑤, 02④): read from the workspace's `repoHealth` (§4 counts) and `mainCheckoutActions`.

    /** What the bar draws: its status, and the one button it offers — Review while files are uncommitted, Push once only
     *  commits are left, none without the capability. Null hides the bar: a clean, pushed checkout, or one whose runner
     *  reports no counts (an older runner, or no repository). */
    data class Bar(val root: String, val branch: String?, val status: String, val fileCount: Int, val ahead: Int, val upstream: String?,
        val fingerprint: String, val state: String, val button: Button?)
    enum class Button { REVIEW, PUSH }

    fun bar(repoHealth: JsonObject?, actionsSupported: Boolean, l10n: OrbitL10n = EN): Bar? {
        val h = repoHealth ?: return null
        val root = h.str("root") ?: return null
        val count = h.int("fileCount") ?: return null
        val ahead = h.int("ahead") ?: 0
        if (count <= 0 && ahead <= 0) return null
        val button = when {
            !actionsSupported -> null
            count > 0 -> Button.REVIEW
            else -> Button.PUSH
        }
        return Bar(root, h.str("branch"), barStatus(count, ahead, l10n), count, ahead, h.str("upstream"), h.str("fingerprint").orEmpty(),
            h.str("state") ?: "dirty", button)
    }

    /** A worktree session's bar says Review; a Shared session, whose files the review commits, says Review and commit…. */
    fun reviewLabel(isolated: Boolean, l10n: OrbitL10n = EN) =
        l10n.t(if (isolated) Projects.checkoutReview else Projects.checkoutReviewAndCommitShort)

    // -----------------------------------------------------------------------------------------------------------
    // Requests (§5): what `POST /workspaces/:id/main-checkout/actions` takes, each kind with only its own fields.

    data class Request(val kind: String, val root: String, val fingerprint: String, val requestId: String,
        val files: List<String>? = null, val message: String? = null, val targetSessionId: String? = null,
        val initiatedFromSessionId: String? = null,
        val name: String? = null, val email: String? = null)

    fun move(root: String, fingerprint: String, files: List<String>, targetSessionId: String, requestId: String, from: String?) =
        Request("move", root, fingerprint, requestId, files = files, targetSessionId = targetSessionId, initiatedFromSessionId = from)
    fun commit(root: String, fingerprint: String, files: List<String>, message: String, requestId: String, from: String?) =
        Request("commit", root, fingerprint, requestId, files = files, message = message.trim(), initiatedFromSessionId = from)
    fun push(root: String, fingerprint: String, requestId: String, from: String?) = Request("push", root, fingerprint, requestId, initiatedFromSessionId = from)
    fun rescue(root: String, fingerprint: String, requestId: String, from: String?) = Request("rescue", root, fingerprint, requestId, initiatedFromSessionId = from)
    fun discard(root: String, fingerprint: String, files: List<String>, requestId: String, from: String?) =
        Request("discard", root, fingerprint, requestId, files = files, initiatedFromSessionId = from)

    /** set_identity: the name and email for `root`'s own .git/config; `fingerprint` is the refused action's. */
    fun setIdentity(root: String, fingerprint: String, name: String, email: String, requestId: String, from: String?) =
        Request("set_identity", root, fingerprint, requestId, initiatedFromSessionId = from, name = name.trim(), email = email.trim())
    /** The refused action again, as it was asked, under a new request id. */
    fun retrying(r: Retry, requestId: String, from: String?) =
        Request(r.kind, r.root, r.fingerprint, requestId, files = r.files, message = r.message, targetSessionId = r.targetSessionId, initiatedFromSessionId = from)

    /** The body, in the contract's field order; fields a kind does not take are never sent (the server answers them with 400). */
    fun encode(r: Request): JsonObject = buildJsonObject {
        put("kind", r.kind)
        put("root", r.root)
        put("fingerprint", r.fingerprint)
        if (r.kind == "move" || r.kind == "commit" || r.kind == "discard") r.files?.let { files -> putJsonArray("files") { files.forEach { add(it) } } }
        if (r.kind == "commit") r.message?.let { put("message", it) }
        if (r.kind == "move") r.targetSessionId?.let { put("targetSessionId", it) }
        if (r.kind == "set_identity") { r.name?.let { put("name", it) }; r.email?.let { put("email", it) } }
        put("requestId", r.requestId)
        r.initiatedFromSessionId?.let { put("initiatedFromSessionId", it) }
    }

    // -----------------------------------------------------------------------------------------------------------
    // Copy (shared `MAIN_CHECKOUT_COPY` and builders).

    val COPY_LABEL get() = EN.t(Projects.checkoutLabel)
    val COPY_MOVE_TO_THIS_WORKTREE get() = EN.t(Projects.checkoutMoveToThisWorktree)
    val COPY_MOVE_TO_A_WORKTREE get() = EN.t(Projects.checkoutMoveToAWorktree)
    val COPY_SAVE_AND_CLEAN get() = EN.t(Projects.checkoutSaveAndClean)
    val COPY_SAVE_AND_CLEAN_HINT get() = EN.t(Projects.checkoutSaveAndCleanHint)
    val COPY_ASK_AGENT get() = EN.t(Projects.checkoutAskAgent)
    val COPY_ASK_AGENT_HINT get() = EN.t(Projects.checkoutAskAgentHint)
    val COPY_LEAVE_AS_IS get() = EN.t(Projects.checkoutLeaveAsIs)
    val COPY_REVIEW get() = EN.t(Projects.checkoutReview)
    val COPY_REVIEW_AND_COMMIT_SHORT get() = EN.t(Projects.checkoutReviewAndCommitShort)
    val COPY_REVIEW_MAIN_CHECKOUT get() = EN.t(Projects.checkoutReviewMainCheckout)
    val COPY_NOT_SHOWN get() = EN.t(Projects.checkoutNotShown)
    val COPY_TARGET_OPENED_FROM get() = EN.t(Projects.checkoutTargetOpenedFrom)
    val COPY_TARGET_BUSY get() = EN.t(Projects.checkoutTargetBusy)
    val COPY_CLEAN_UP_CHECKOUT get() = EN.t(Projects.checkoutCleanUp)
    val COPY_DISCARD get() = EN.t(Projects.checkoutDiscard)
    val COPY_CHOOSE_FILES_FIRST get() = EN.t(Projects.checkoutChooseFilesFirst)
    val COPY_MORE_ACTIONS get() = EN.t(Projects.checkoutMoreActions)
    /** A handled card's muted line, in place of its Move hint (shared `mainCheckoutCardHandledCopy`). */
    val COPY_CARD_HANDLED_RESULT get() = EN.t(Projects.checkoutHandledResult)
    val COPY_CARD_HANDLED_GONE get() = EN.t(Projects.checkoutHandledGone)
    /** How old a card must be before the heartbeat's checkout can speak for it (shared `MAIN_CHECKOUT_CARD_HEALTH_LAG_SECONDS`):
     *  right after the card the heartbeat still reports the checkout from before the turn. */
    const val CARD_HEALTH_LAG_SECONDS = 120.0

    fun filesCount(n: Int, l10n: OrbitL10n = EN) = l10n.t(Projects.checkoutFiles, mapOf("count" to n))
    fun shortSha(sha: String?) = sha.orEmpty().take(7)

    /** "a", "a and b", "a, b and c", "a, b, c and 4 more". */
    fun namePaths(paths: List<String>, l10n: OrbitL10n = EN): String {
        val join = { some: List<String> -> some.joinToString(l10n.t(Projects.checkoutPathsSeparator)) }
        return when {
            paths.size <= 1 -> paths.firstOrNull().orEmpty()
            paths.size <= 3 -> l10n.t(Projects.checkoutPathsAnd, mapOf("paths" to join(paths.dropLast(1)), "last" to paths.last()))
            else -> l10n.t(Projects.checkoutPathsMore, mapOf("paths" to join(paths.take(3)), "count" to (paths.size - 3)))
        }
    }

    fun cardTitle(fileCount: Int, truncated: Boolean, l10n: OrbitL10n = EN) =
        l10n.t(if (truncated) Projects.checkoutCardTitleAtLeast else Projects.checkoutCardTitle, mapOf("count" to fileCount))

    /** The card's second line: its root (tag 0) and branch (tag 1) are set in monospace by the card ([cardSubtitle] is its plain text). */
    fun cardSubtitleSegments(root: String, branch: String?, l10n: OrbitL10n = EN) =
        if (branch != null) l10n.segments(Projects.checkoutCardWhere, mapOf("root" to root, "branch" to branch))
        else l10n.segments(Projects.checkoutCardWhereNoBranch, mapOf("root" to root))

    fun cardSubtitle(root: String, branch: String?, l10n: OrbitL10n = EN) =
        cardSubtitleSegments(root, branch, l10n).joinToString("") { it.plainText() }

    fun moreFiles(hidden: Int, l10n: OrbitL10n = EN) = l10n.t(Projects.checkoutMoreFiles, mapOf("count" to hidden))
    fun truncatedNote(limit: Int = FILE_LIMIT, l10n: OrbitL10n = EN) = l10n.t(Projects.checkoutTruncated, mapOf("limit" to limit))
    fun reviewAndCommit(branch: String, l10n: OrbitL10n = EN) = l10n.t(Projects.checkoutReviewAndCommit, mapOf("branch" to branch))
    /** The Move hint: the session's branch is tag 0, which the card sets in monospace ([moveHint] is its plain text). */
    fun moveHintSegments(sessionBranch: String, l10n: OrbitL10n = EN) = l10n.segments(Projects.checkoutMoveHint, mapOf("branch" to sessionBranch))
    fun moveHint(sessionBranch: String, l10n: OrbitL10n = EN) = moveHintSegments(sessionBranch, l10n).joinToString("") { it.plainText() }
    fun chooseFiles(chosen: Int, total: Int, l10n: OrbitL10n = EN) =
        l10n.t(Projects.checkoutChooseFiles, mapOf("chosen" to chosen, "total" to total))
    fun commitButton(chosen: Int, branch: String, l10n: OrbitL10n = EN) =
        l10n.t(Projects.checkoutCommitFiles, mapOf("count" to chosen, "branch" to branch))
    fun uncommitted(n: Int, l10n: OrbitL10n = EN) = l10n.t(Projects.checkoutUncommitted, mapOf("count" to n))

    /** A commit's message (shared `mainCheckoutDefaultCommitMessage`): the review has no box to type one in, so it is named after
     *  the chosen files — base names, and Add or Remove when every file was added or deleted. */
    fun defaultCommitMessage(files: List<File>): String {
        fun all(status: String) = files.isNotEmpty() && files.all { it.status == status }
        val verb = if (all("A")) "Add" else if (all("D")) "Remove" else "Update"
        val names = files.map { it.path.substringAfterLast('/') }
        if (names.size <= 3) return "$verb ${namePaths(names, EN)}"
        val more = names.size - 3
        return "$verb ${names.take(3).joinToString(", ")} and $more more ${if (more == 1) "file" else "files"}"
    }

    fun discardButton(chosen: Int, l10n: OrbitL10n = EN) = l10n.t(Projects.checkoutDiscardFiles, mapOf("count" to chosen))
    /** The review sheet's ⋯ menu: Move acts on the chosen files, so it says how many. */
    fun moveFiles(chosen: Int, l10n: OrbitL10n = EN) =
        if (chosen > 0) l10n.t(Projects.checkoutMoveFiles, mapOf("count" to chosen)) else l10n.t(Projects.checkoutMoveToAWorktree)
    /** The review sheet's ⋯ menu: Save acts on every uncommitted file, chosen or not, so it says "all" and the total. A count
     *  the runner stopped at is a lower bound, so it is left out. */
    fun saveAllAndClean(total: Int, truncated: Boolean, l10n: OrbitL10n = EN) =
        if (truncated || total < 1) l10n.t(Projects.checkoutSaveAndClean) else l10n.t(Projects.checkoutSaveAllAndClean, mapOf("count" to total))
    fun discardTitle(chosen: Int, l10n: OrbitL10n = EN) = l10n.t(Projects.checkoutDiscardTitle, mapOf("count" to chosen))
    fun discardBody(chosen: Int, branch: String, l10n: OrbitL10n = EN) =
        l10n.t(Projects.checkoutDiscardBody, mapOf("count" to chosen, "branch" to branch))

    fun barStatus(fileCount: Int, ahead: Int, l10n: OrbitL10n = EN): String {
        // Clean with commits ahead says the short "N not pushed", so the count survives a phone's width (board 02⑥).
        if (fileCount <= 0) return if (ahead > 0) l10n.t(Projects.checkoutNotPushedShort, mapOf("count" to ahead)) else l10n.t(Projects.checkoutClean)
        val parts = mutableListOf(l10n.t(Projects.checkoutUncommittedFiles, mapOf("count" to fileCount)))
        if (ahead > 0) parts += l10n.t(Projects.checkoutNotPushed, mapOf("count" to ahead))
        return parts.joinToString(" · ")
    }

    // The "Not pushed" group of the review sheet (board 02⑦, iOS ③⑤).

    fun notPushedHeading(ahead: Int, l10n: OrbitL10n = EN) = l10n.t(Projects.checkoutNotPushedTitle, mapOf("count" to ahead))
    fun notPushedFooter(branch: String?, upstream: String?, l10n: OrbitL10n = EN) =
        l10n.t(Projects.checkoutOnNotOn, mapOf("branch" to (branch ?: "HEAD"), "upstream" to (upstream ?: l10n.t(Projects.checkoutItsUpstream))))
    fun notListed(count: Int, l10n: OrbitL10n = EN) = l10n.t(Projects.checkoutMoreNotListed, mapOf("count" to count))
    fun moreCommits(hidden: Int, l10n: OrbitL10n = EN) = l10n.t(Projects.checkoutMoreCommits, mapOf("count" to hidden))

    /** What the group draws. Beside uncommitted files it folds to the newest commit and "N more"; alone it lists them all.
     *  Null: nothing to show (no list from the runner, or nothing ahead). */
    data class NotPushed(val heading: String, val shown: List<BranchCommit>, val hidden: Int, val notListed: Int, val footer: String)

    fun notPushed(snapshot: Snapshot, expanded: Boolean = false, l10n: OrbitL10n = EN): NotPushed? {
        val commits = snapshot.commits?.takeIf { it.isNotEmpty() } ?: return null
        val fold = snapshot.files.isNotEmpty() && !expanded
        val shown = if (fold) commits.take(1) else commits
        return NotPushed(notPushedHeading(maxOf(snapshot.ahead, commits.size), l10n), shown, commits.size - shown.size,
            if (snapshot.commitsTruncated) (snapshot.ahead - commits.size).coerceAtLeast(0) else 0,
            notPushedFooter(snapshot.branch, snapshot.upstream, l10n))
    }

    fun pushLabel(upstream: String, l10n: OrbitL10n = EN) = l10n.t(Projects.checkoutPushTo, mapOf("upstream" to upstream))
    fun managedBranchWarning(projectTitle: String, l10n: OrbitL10n = EN) =
        l10n.t(Projects.checkoutManagedBranchWarning, mapOf("project" to projectTitle))

    // -----------------------------------------------------------------------------------------------------------
    // Result lines (board 03; shared `mainCheckoutResultLine`).

    enum class Tone { OK, REFUSED, WAITING }
    data class Link(val action: String, val label: String)
    data class Line(val tone: Tone, val lead: String, val text: String, val link: Link? = null)

    private val NOTHING = mapOf("move" to Projects.checkoutNothingMoved, "commit" to Projects.checkoutNothingCommitted,
        "push" to Projects.checkoutNothingPushed, "rescue" to Projects.checkoutNothingSaved, "discard" to Projects.checkoutNothingDiscarded,
        "set_identity" to Projects.checkoutNothingSet)
    private val GIT_VERB = mapOf("move" to Projects.checkoutGitMove, "commit" to Projects.checkoutGitCommit, "push" to Projects.checkoutGitPush,
        "rescue" to Projects.checkoutGitSave, "discard" to Projects.checkoutGitDiscard, "set_identity" to Projects.checkoutGitSet)
    /** GIT_IDENTITY_MISSING: the git write the action needed first. */
    private val IDENTITY_NEEDED_FOR = mapOf("move" to Projects.checkoutGitSaveRescue, "commit" to Projects.checkoutGitCommit,
        "push" to Projects.checkoutGitCommit, "rescue" to Projects.checkoutGitSaveRescue, "discard" to Projects.checkoutGitSaveRescue,
        "set_identity" to Projects.checkoutGitCommit)
    private val CANT = mapOf("move" to Projects.checkoutCantMove, "commit" to Projects.checkoutCantCommit, "push" to Projects.checkoutCantPush,
        "rescue" to Projects.checkoutCantSave, "discard" to Projects.checkoutCantDiscard, "set_identity" to Projects.checkoutCantSet)

    private fun line(tone: Tone, lead: String, rest: String, link: Link? = null) = Line(tone, lead, lead + rest, link)

    private fun blockedState(state: String?) = when (state) {
        "unmerged" -> Projects.checkoutBlockedUnmerged
        "merge" -> Projects.checkoutBlockedMerge
        "rebase" -> Projects.checkoutBlockedRebase
        "revert" -> Projects.checkoutBlockedRevert
        "cherry-pick" -> Projects.checkoutBlockedCherryPick
        else -> Projects.checkoutBlockedUnfinished
    }

    private fun remoteOf(upstream: String?) = upstream?.substringBefore('/')?.ifEmpty { null } ?: "origin"

    /** BRANCH_HELD: "16:36" on the reader's clock, or "14:36 UTC". */
    private fun clockTime(iso: String, zone: ZoneId?): String? = runCatching {
        DateTimeFormatter.ofPattern("HH:mm").withZone(zone ?: ZoneOffset.UTC).format(Instant.parse(iso)) + if (zone == null) " UTC" else ""
    }.getOrNull()

    /** [sessionId]: the session the line is in; [targetTitle]: a move into another session's title; [isolated]: false in a Shared session;
     *  [zone]: the reader's, for a clock time. */
    fun resultLine(r: Result, sessionId: String? = null, targetTitle: String? = null, isolated: Boolean = true, l10n: OrbitL10n = EN,
        zone: ZoneId? = null): Line {
        fun t(key: String, vararg params: Pair<String, Any>) = l10n.t(key, mapOf(*params))
        val branch = r.branch ?: "HEAD"
        val upstream = r.upstream ?: "origin/$branch"
        val outcome = NOTHING[r.kind]?.let { t(it) } ?: t(Projects.checkoutNothingChanged)
        val nothing = t(Projects.checkoutLead, "outcome" to outcome)
        val count = r.fileCount ?: 0
        val paths = r.paths
        val named = namePaths(paths, l10n)
        val runner = r.runnerName ?: t(Projects.checkoutTheRunner)
        val reason = if (r.gitMessage.isNullOrEmpty()) "" else t(Projects.checkoutGitReason, "message" to r.gitMessage)
        val rescueBranch = r.rescueBranch.toString()
        fun after() = if ((r.remaining ?: 0) > 0) t(Projects.checkoutAfterRemaining, "count" to r.remaining!!, "branch" to rescueBranch)
            else t(Projects.checkoutAfterClean, "branch" to rescueBranch)
        if (r.status == "done") when (r.kind) {
            "move" -> {
                val lead = if (targetTitle != null && r.targetSessionId != null && r.targetSessionId != sessionId)
                    t(Projects.checkoutMovedInto, "count" to count, "session" to targetTitle) else t(Projects.checkoutMovedHere, "count" to count)
                return line(Tone.OK, lead, after(), Link("view-changes", t(Projects.checkoutViewChanges)))
            }
            "commit" -> return line(Tone.OK, t(Projects.checkoutCommitted, "count" to count, "branch" to branch),
                t(if (!isolated) Projects.checkoutCommittedRestShared else Projects.checkoutCommittedRest,
                    "sha" to shortSha(r.head), "subject" to r.subject.orEmpty()), Link("push", pushLabel(upstream, l10n)))
            "push" -> {
                val lead = t(Projects.checkoutPushed, "branch" to branch, "remote" to remoteOf(upstream))
                return if (r.remoteBefore != null) line(Tone.OK, lead, t(Projects.checkoutPushedRange, "range" to "${shortSha(r.remoteBefore)}..${shortSha(r.remoteAfter)}"))
                else line(Tone.OK, lead, t(Projects.checkoutPushedNewBranch, "sha" to shortSha(r.remoteAfter)))
            }
            "rescue" -> return line(Tone.OK, t(Projects.checkoutSaved, "count" to count, "branch" to rescueBranch),
                t(Projects.checkoutSavedRest, "sha" to shortSha(r.head)), Link("open-in-new-session", t(Projects.checkoutOpenInNewSession)))
            "discard" -> return line(Tone.OK, t(Projects.checkoutDiscarded, "count" to count), after())
            "set_identity" -> return line(Tone.OK, t(Projects.checkoutIdentitySaved, "root" to r.root), t(Projects.checkoutIdentitySavedRest, "runner" to runner))
        }
        val reviewAgain = Link("review-again", t(Projects.checkoutReviewAgain))
        val cant = t(Projects.checkoutLead, "outcome" to (CANT[r.kind]?.let { t(it) } ?: t(Projects.checkoutCantDoThat)))
        return when (r.code) {
            "FINGERPRINT_STALE" -> line(Tone.REFUSED, nothing,
                if (paths.isNotEmpty()) t(Projects.checkoutStalePaths, "paths" to named) else t(Projects.checkoutStale), reviewAgain)
            "HEAD_MOVED" -> line(Tone.REFUSED, nothing, t(Projects.checkoutHeadMoved, "branch" to branch, "sha" to shortSha(r.head)), reviewAgain)
            "MOVE_CONFLICT" -> line(Tone.REFUSED, nothing, t(Projects.checkoutMoveConflict, "paths" to named, "count" to paths.size, "branch" to branch),
                Link("ask-agent-combine", t(Projects.checkoutAskCombine)))
            "MOVE_SOURCE_CHANGED" -> line(Tone.REFUSED, t(Projects.checkoutCopiedNotCleared, "count" to count),
                t(Projects.checkoutChangedWhileMoving, "paths" to named, "branch" to rescueBranch),
                Link("review-again", t(Projects.checkoutReviewMainCheckout)))
            "TARGET_BUSY" -> line(Tone.REFUSED, nothing, t(Projects.checkoutTargetWorking))
            "CHECKOUT_BLOCKED" -> line(Tone.REFUSED, cant, t(blockedState(r.state)), Link("clean-up-checkout", t(Projects.checkoutCleanUp)))
            "DETACHED" -> line(Tone.REFUSED, cant, t(Projects.checkoutDetached))
            "NO_HEAD" -> line(Tone.REFUSED, cant, t(Projects.checkoutNoHead))
            "NOTHING_TO_PUSH" -> line(Tone.REFUSED, t(Projects.checkoutNothingToPush), t(Projects.checkoutAlreadyOn, "branch" to branch, "upstream" to upstream))
            "NO_REMOTE" -> line(Tone.REFUSED, nothing, t(Projects.checkoutNoRemote, "branch" to branch))
            "PUSH_REJECTED" -> line(Tone.REFUSED, t(Projects.checkoutPushRejected),
                if ((r.behind ?: 0) > 0) t(Projects.checkoutPushRejectedBehind, "upstream" to upstream, "count" to r.behind!!)
                else t(Projects.checkoutPushRejectedCommits, "upstream" to upstream),
                Link("ask-agent-rebase-push", t(Projects.checkoutAskRebasePush)))
            "PUSH_AUTH_FAILED" -> line(Tone.REFUSED, t(Projects.checkoutPushFailed),
                t(Projects.checkoutPushAuthFailed, "remote" to remoteOf(upstream), "reason" to reason))
            "PUSH_FAILED" -> line(Tone.REFUSED, t(Projects.checkoutPushFailed),
                t(Projects.checkoutPushCouldnt, "remote" to remoteOf(upstream), "reason" to reason))
            "BRANCH_HELD" -> {
                val held = upstream.substringAfter('/')
                val work = if (r.heldForPrivate) t(Projects.checkoutHeldPrivate)
                    else r.heldForTitle?.let { t(Projects.checkoutHeldWork, "title" to it) } ?: t(Projects.checkoutHeldAnother)
                val time = r.heldUntil?.let { clockTime(it, zone) }
                line(Tone.REFUSED, nothing, if (time != null) t(Projects.checkoutBranchHeldUntil, "branch" to held, "work" to work, "time" to time)
                    else t(Projects.checkoutBranchHeld, "branch" to held, "work" to work))
            }
            "RESCUE_FAILED" -> line(Tone.REFUSED, nothing, t(Projects.checkoutRescueFailed, "reason" to reason))
            // A Discard that failed part way: every chosen file is on its rescue branch.
            "ACTION_FAILED" -> {
                val action = GIT_VERB[r.kind]?.let { t(it) } ?: r.kind
                if (!r.rescueBranch.isNullOrEmpty()) line(Tone.REFUSED, nothing,
                    t(Projects.checkoutGitCouldntCopy, "action" to action, "reason" to reason, "branch" to r.rescueBranch), reviewAgain)
                else line(Tone.REFUSED, nothing, t(Projects.checkoutGitCouldnt, "action" to action, "reason" to reason))
            }
            "GIT_IDENTITY_MISSING" -> line(Tone.REFUSED, nothing, t(Projects.checkoutIdentityMissing, "runner" to runner, "root" to r.root,
                "action" to t(IDENTITY_NEEDED_FOR[r.kind] ?: Projects.checkoutGitCommit)))
            "ACTION_IN_FLIGHT" -> line(Tone.REFUSED, nothing, t(Projects.checkoutInFlight))
            "CHECKOUT_NOT_REPORTED" -> line(Tone.REFUSED, nothing, t(Projects.checkoutNotReported, "runner" to runner))
            "RUNNER_OFFLINE" -> line(Tone.WAITING, t(Projects.checkoutWaitingRunner),
                t(Projects.checkoutWaitingRunnerRest, "runner" to runner, "minutes" to (r.minutes ?: 0)), Link("cancel", t(Common.cancel)))
            "TIMEOUT" -> line(Tone.REFUSED, t(Projects.checkoutTimedOut), t(Projects.checkoutTimedOutRest, "runner" to runner, "minutes" to (r.minutes ?: 0)))
            "CANCELLED" -> line(Tone.REFUSED, t(Projects.checkoutCancelled), t(Projects.checkoutCancelledRest))
            else -> line(Tone.REFUSED, t(Projects.checkoutLeadAlone, "outcome" to outcome), "")
        }
    }

    // -----------------------------------------------------------------------------------------------------------
    // The form under a GIT_IDENTITY_MISSING line (shared `MAIN_CHECKOUT_IDENTITY_COPY` and helpers).

    val COPY_IDENTITY_NAME get() = EN.t(Projects.checkoutIdentityName)
    val COPY_IDENTITY_EMAIL get() = EN.t(Projects.checkoutIdentityEmail)
    val COPY_IDENTITY_SUBMIT get() = EN.t(Projects.checkoutIdentitySubmit)
    val COPY_IDENTITY_SAVING get() = EN.t(Projects.checkoutIdentitySaving)

    /** Under the fields: what is written, and where. */
    fun identityNote(root: String, l10n: OrbitL10n = EN) = l10n.t(Projects.checkoutIdentityNote, mapOf("root" to root))

    /** Why a value can't be git's user.name / user.email, or null when it can: non-blank, one line. */
    fun identityFieldError(field: String, value: String, l10n: OrbitL10n = EN): String? {
        val name = field == "name"
        if (value.isBlank()) return l10n.t(if (name) Projects.checkoutIdentityEnterName else Projects.checkoutIdentityEnterEmail)
        if (value.any { it == '\r' || it == '\n' || it == '\u0000' })
            return l10n.t(if (name) Projects.checkoutIdentityNameOneLine else Projects.checkoutIdentityEmailOneLine)
        return null
    }

    /** Whether a GIT_IDENTITY_MISSING line is answered: a later set_identity on the same checkout is done. */
    fun identityAnswered(refusal: Result, laterResults: List<Result>) =
        laterResults.any { it.kind == "set_identity" && it.status == "done" && it.root == refusal.root }

    // -----------------------------------------------------------------------------------------------------------
    // A handled card (shared `mainCheckoutCardHandled`): kept as history, its buttons held, one muted line saying why.

    enum class Handled(val key: String) {
        RESULT(Projects.checkoutHandledResult), GONE(Projects.checkoutHandledGone);
        val line get() = EN.t(key)
        fun line(l10n: OrbitL10n) = l10n.t(key)
    }

    /** RESULT when a Move or Save to a rescue branch written after the card in the same session succeeded for all its files, GONE
     *  when the checkout provably holds none of its paths, null while it is live. A refusal, a partial move or a move of fewer files
     *  keeps it live, and so does a checkout Orbit can't see whole. [current] is a snapshot (`files`) or the heartbeat's repo
     *  (`paths`: tracked only and capped, so they settle nothing unless they number `fileCount`). [cardAgeSeconds] is how long ago
     *  the card was written: under [CARD_HEALTH_LAG_SECONDS], or null, [current] is not read. */
    fun handled(notice: ChangedNotice, laterResults: List<Result>, current: JsonObject?, cardAgeSeconds: Double?): Handled? {
        val took = laterResults.any { r ->
            r.root == notice.root && r.status == "done" && (r.kind == "rescue" || ((r.kind == "move" || r.kind == "discard") && (r.fileCount ?: 0) >= notice.files.size))
        }
        if (took) return Handled.RESULT
        if (cardAgeSeconds == null || cardAgeSeconds < CARD_HEALTH_LAG_SECONDS) return null
        current ?: return null
        if (current.str("root") != notice.root) return null
        val fileCount = current.int("fileCount") ?: return null
        if (fileCount == 0) return Handled.GONE
        val listed = (current["files"] as? JsonArray)?.let { a -> a.filterIsInstance<JsonObject>().mapNotNull { it.str("path") } }
            ?: (current["paths"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } ?: return null
        if (current.bool("truncated") || listed.size < fileCount) return null
        val now = listed.toSet()
        return if (notice.files.any { it.path in now }) null else Handled.GONE
    }

    /** Seconds since an event's `ts`, or null when it carries none that reads. */
    fun ageSeconds(ts: String?, nowMillis: Long = System.currentTimeMillis()): Double? =
        ts?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() }?.let { (nowMillis - it) / 1000.0 }

    // -----------------------------------------------------------------------------------------------------------
    // "Ask the agent …": prompts put in the composer, never sent by themselves (not on the board; the contract leaves them
    // to the client that draws them).

    fun askAboutPrompt(root: String, branch: String?, paths: List<String>, isolated: Boolean) =
        "The main checkout $root${branch?.let { " on $it" } ?: ""} has uncommitted changes" +
            (if (isolated) " outside this session's worktree" else "") +
            (if (paths.isNotEmpty()) ": ${namePaths(paths, EN)}" else "") +
            ". Look at them and tell me where they came from and whether they belong to this session's work, then suggest what to do " +
            "with them. Don't change anything yet."

    fun combinePrompt(paths: List<String>, branch: String?) =
        "Moving the main checkout's uncommitted changes into this worktree was refused: ${namePaths(paths, EN)} " +
            "${if (paths.size == 1) "is" else "are"} also changed here, in the same lines. Combine the main checkout's version with this " +
            "worktree's so both changes are kept, then clear those files from the main checkout${branch?.let { " (on $it)" } ?: ""}. " +
            "Tell me what you combined."

    /** The first message of the session Save & clean's "Open in a new session" opens (the macOS client's words). */
    fun rescuePrompt(rescueBranch: String) =
        "The main checkout's uncommitted changes were saved to $rescueBranch. " +
            "Look at what that branch holds compared with its parent and tell me what it contains."

    fun rebasePushPrompt(root: String, branch: String?, upstream: String?) =
        "Pushing ${branch ?: "the branch"} from the main checkout $root was rejected: ${upstream ?: "its upstream"} has commits it doesn't. " +
            "In the main checkout, rebase ${branch ?: "the branch"} onto ${upstream ?: "its upstream"}, resolve any conflicts, and push it again. " +
            "Never force-push."

    // -----------------------------------------------------------------------------------------------------------
    // Board 04: switching worktree isolation.

    val ISO_TURN_ON_TITLE get() = EN.t(Projects.worktreeIsolationOnTitle)
    val ISO_TURN_OFF_TITLE get() = EN.t(Projects.worktreeIsolationOffTitle)
    val ISO_UNCHANGED get() = EN.t(Projects.worktreeIsolationUnchanged)
    val ISO_UNSEEN get() = EN.t(Projects.worktreeIsolationUnseen)
    val ISO_REVIEW_FILES get() = EN.t(Projects.worktreeIsolationReviewFiles)
    val ISO_CANCEL get() = EN.t(Common.cancel)
    val ISO_TURN_ON get() = EN.t(Projects.worktreeIsolationTurnOn)
    val ISO_TURN_OFF get() = EN.t(Projects.worktreeIsolationTurnOff)
    val ISO_CLEAN_UP_CHECKOUT get() = EN.t(Projects.checkoutCleanUp)
    val ISO_LABEL get() = EN.t(Projects.worktreeIsolationSwitch)
    val ISO_DESCRIPTION get() = EN.t(Projects.worktreeIsolationSwitchDetail)

    fun isolationDirtyBody(root: String, fileCount: Int, branch: String, head: String, l10n: OrbitL10n = EN) =
        l10n.t(Projects.worktreeIsolationDirty, mapOf("root" to root, "count" to fileCount, "branch" to branch, "sha" to shortSha(head)))

    fun isolationStuckBody(root: String, state: String, l10n: OrbitL10n = EN): String =
        if (state == "unmerged") l10n.t(Projects.worktreeIsolationConflicts, mapOf("root" to root))
        else l10n.t(Projects.worktreeIsolationStuck, mapOf("root" to root, "operation" to state))

    fun isolationOffBody(root: String, unmergedSessions: Int, l10n: OrbitL10n = EN): String =
        l10n.t(Projects.worktreeIsolationOffBody, mapOf("root" to root, "count" to unmergedSessions))

    /** Which board 04 dialog a switch press opens, or null to switch at once (a clean checkout; turning off with no unmerged worktree). */
    sealed interface IsolationDialog {
        data class Dirty(val body: String) : IsolationDialog
        data class Stuck(val body: String) : IsolationDialog
        data object Unseen : IsolationDialog
        data class Off(val body: String) : IsolationDialog
    }

    /** Turning on reads the workspace's heartbeat entry: dirty, stuck, or unseen asks first; clean switches. */
    fun turnOnDialog(repoHealth: JsonObject?, l10n: OrbitL10n = EN): IsolationDialog? {
        val h = repoHealth ?: return IsolationDialog.Unseen
        val root = h.str("root") ?: return IsolationDialog.Unseen
        val state = h.str("state") ?: return IsolationDialog.Unseen
        if (state in BLOCKING_STATES) return IsolationDialog.Stuck(isolationStuckBody(root, state, l10n))
        val count = h.int("fileCount") ?: if (state == "dirty") return IsolationDialog.Unseen else 0
        if (count <= 0) return null
        return IsolationDialog.Dirty(isolationDirtyBody(root, count, h.str("branch") ?: "HEAD", h.str("head").orEmpty(), l10n))
    }

    /** Turning off asks only while sessions keep unmerged worktrees. */
    fun turnOffDialog(root: String, unmergedSessions: Int, l10n: OrbitL10n = EN): IsolationDialog? =
        if (unmergedSessions <= 0) null else IsolationDialog.Off(isolationOffBody(root, unmergedSessions, l10n))

    /** A session of the list that still holds a worktree nobody merged: open, isolated, on a branch, neither merged nor in its target. */
    fun holdsUnmergedWorktree(session: JsonObject): Boolean =
        session.str("isolationStatus") == "worktree" && !session.str("branch").isNullOrEmpty() &&
            session.str("mergeStatus") != "merged" && !session.bool("branchMerged") && session.str("deletedAt") == null
}
