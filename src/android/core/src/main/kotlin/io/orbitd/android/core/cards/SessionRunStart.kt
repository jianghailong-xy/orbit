package io.orbitd.android.core.cards

import kotlinx.serialization.json.JsonObject
import java.time.Instant
import java.time.ZoneId

/**
 * The card a session draws when no engine ever ran on it (A08-5; iOS 698b707ea, OrbitKit `SessionRunStart`): "This run never started".
 * Two tiers, one card. A refused SOURCE (`sourceState == REFUSED`, or checkout-time `<CODE>: ...` on `PINNED`/`SELECTED`) is terminal,
 * so the way on is a new run — "Start it again" — and the card carries the code, the ref and the runner's own words the server wrote
 * down, in the prose of its `fixAction`. A machine-side reason (`error` on a failed or queued run) leaves the conversation resumable —
 * "Send it again", or "Start it again" on a task's run — or waits on the runner. An Antigravity or DeepSeek Harness engine that is missing or refusing to start is not
 * claimed here (except `UNSUPPORTED_PLATFORM`, which shares `ENGINE_UNSUPPORTED`): those have cards of their own. A Claude turn the
 * runner refused for its region (docs/claude-region-check-contract.md, board 03) is claimed before every reason read by pattern, with
 * its three ways out.
 */
object SessionRunStart {
    const val title = "This run never started"
    const val refusedState = "REFUSED"
    const val unresolvedBlockerKind = "SOURCE_UNRESOLVED"
    const val chatAction = "Chat about this"
    const val startItAgain = "Start it again"
    const val startingAgain = "Starting a new run…"
    const val offlineLabel = "Disconnected — runner went offline"
    const val installAdvice = "Install it from the Machines & models page, then send your message again."
    private const val installWaitingAdvice = "Install it from the Machines & models page, and this run starts as soon as it’s installed."
    private const val diedBodyFallback = "The CLI exited on startup with no output. Retrying on this runner rarely helps; the runner’s own report says what it has."
    private const val retryGraceMs = 120_000L
    /** What a press of "Chat about this" puts in the composer. */
    const val chatPrefix = "About this run: "

    /** §6.1's three resolved states — the ones a SOURCE refusal can be about (SR45's Legacy split). */
    private val RESOLVED_SOURCE_STATES = setOf("SELECTED", "PINNED", "REFUSED")

    /** §10.1's code → fixAction pairing (`src/shared/src/source.ts` `SOURCE_FIX_ACTIONS`). */
    private val SOURCE_FIX_ACTIONS = mapOf(
        "PROJECT_CODEBASE_UNBOUND" to "BIND_CODEBASE",
        "BASE_REPO_MISMATCH" to "FIX_WORKSPACE_REPO",
        "SOURCE_AUTHORITY_UNREACHABLE" to "RETRY_OR_FIX_CREDENTIALS",
        "SOURCE_REMOTE_MISSING" to "FIX_WORKSPACE_REMOTE",
        "SOURCE_WORK_DIR_NOT_GIT" to "CLONE_WORKSPACE_REPO",
        "BASE_REF_NOT_FOUND" to "FIX_REF",
        "BASE_SHA_UNAVAILABLE" to "RESTORE_COMMIT",
        "DEPENDENCY_BASE_NOT_LANDED" to "SYNC_INTEGRATION_LINE",
        "WORKTREE_REQUIRED" to "ENABLE_ISOLATION",
        "CHECKOUT_FAILED" to "FIX_RUNNER_CHECKOUT",
        "SOURCE_PROTOCOL_UNSUPPORTED" to "UPGRADE_RUNNER",
        "SOURCE_PIN_IMMUTABLE" to "START_NEW_RUN",
        "CODEBASE_AUTHORITY_INVALID" to "FIX_CODEBASE_CONFIG",
        "FORK_SOURCE_NOT_REACHABLE" to "ASSIGN_ON_FORK_RUNNER",
        "FORK_IN_BOUND_PROJECT" to "FORK_OUTSIDE_PROJECT",
    )

    private val SOURCE_ERROR_CODE = Regex("^([A-Z][A-Z_]+): ([\\s\\S]+)$")
    private val WORK_DIR_SENTENCE = Regex("\\bworking directory .+ (?:does not exist|is not a directory|is not usable: .+)$")
    private val UPGRADE_SENTENCE = Regex("requires (?:a newer |an? )?Orbit runner|update this runner first", RegexOption.IGNORE_CASE)
    private val SIGNED_OUT_SENTENCE = Regex("needs authentication|failed to authenticate|signed out|not signed in", RegexOption.IGNORE_CASE)
    private val NOT_INSTALLED_SENTENCE = Regex("isn’t installed|isn't installed|not installed", RegexOption.IGNORE_CASE)
    private val QUEUED_WAIT_GATES = setOf("WORKSPACE_CLONING", "disk_below_floor", "runner_disk_busy", "runner_memory_low")
    private const val CLONE_FAILED_GATE = "WORKSPACE_CLONE_FAILED"

    private val ENGINE_NAMES = mapOf(
        "claude" to "Claude Code",
        "codex" to "Codex",
        "kimi" to "Kimi Code",
        "antigravity" to "Antigravity CLI",
        "opencode" to "OpenCode",
        "dsh" to "DeepSeek Harness",
        "cursor" to "Cursor CLI",
        "grok" to "Grok Build",
        "pi" to "Pi",
    )

    private fun engineName(engine: String?): String = engine?.let(ENGINE_NAMES::get) ?: "this engine"

    /** Whether [message] names a signed-out / needs-authentication failure. */
    fun isSignedOutError(message: String?): Boolean = message != null && SIGNED_OUT_SENTENCE.containsMatchIn(message)

    private fun isRetryPending(retryAt: String?, nowMs: Long): Boolean {
        if (retryAt.isNullOrBlank()) return false
        val atMs = runCatching { Instant.parse(retryAt).toEpochMilli() }.getOrNull() ?: return false
        return atMs - nowMs > -retryGraceMs
    }

    /** The region check's three ways out (board 03) are OTHER_PROVIDER — the same Claude Code on a credential Anthropic isn't behind —
     * MOVE_SESSION, to a workspace on another machine, and CHECK_AGAIN, a check now. */
    enum class Kind { START_IT_AGAIN, SEND_IT_AGAIN, OPEN_RUNNER, CHAT_ABOUT_THIS, OTHER_PROVIDER, MOVE_SESSION, CHECK_AGAIN,
        /** Open Machines & models on the session's engine, and retry its workspace's failed clone (`POST /workspaces/:id/clone/retry`). */
        OPEN_PROVIDERS, RETRY_CLONE }
    data class Action(val kind: Kind, val label: String) {
        /** The press that answers the card, rather than the one that only looks around. */
        val primary: Boolean get() = kind == Kind.START_IT_AGAIN || kind == Kind.SEND_IT_AGAIN || kind == Kind.OTHER_PROVIDER ||
            kind == Kind.RETRY_CLONE
    }
    /** A page the body cites, linked after it (the region check's Supported regions): its words and where it goes. */
    data class Link(val label: String, val url: String)
    data class Card(val why: String, val body: String, val lines: List<String> = emptyList(), val actions: List<Action> = emptyList(),
        val footer: String? = null, val link: Link? = null)

    /** The card for a session whose engine never ran, read off its row ([detail], GET /sessions/:id), or null for one this card has
     * nothing to say about. [runnerName] and [runnerVersion] are the assigned runner's; [region] is where its Claude connection last came
     * out (the runner's `region` on GET /runners) — the place a region refusal names, never read out of its sentence. [cloneRepository]
     * is the `owner/name` its workspace clones, for a run its failed clone holds. */
    fun card(detail: JsonObject, runnerName: String? = null, runnerVersion: String? = null, region: JsonObject? = null,
        nowMs: Long = System.currentTimeMillis(), zone: ZoneId = ZoneId.systemDefault(),
        engine: String? = null, signedIn: Boolean = false, queuedReason: String? = null, cloneRepository: String? = null,
        isAutoRetryError: (String) -> Boolean = { false }): Card? {
        refusalCard(detail, runnerName)?.let { return it }
        val status = detail.text("runStatus") ?: detail.text("status")
        val runState = detail.text("runState")
        val isQueued = status == "PENDING" || status == "QUEUED" || runState == "QUEUED"
        val isFailed = status == "FAILED" || (status == null && runState == "FAILED")
        if (!isFailed && !isQueued) return null
        if (isFailed && detail.text("engineStartedAt") != null) return null
        if (isRetryPending(detail.text("retryAt"), nowMs)) return null
        val effectiveQueuedReason = queuedReason ?: detail.text("queuedReason")
        if (isQueued && effectiveQueuedReason in QUEUED_WAIT_GATES) return null
        if (isQueued && effectiveQueuedReason == CLONE_FAILED_GATE)
            return cloneFailedCard(runnerName, cloneRepository, detail.obj("workspace")?.text("cloneError"))
        return machineCard(
            detail.text("error"), runnerName, runnerVersion,
            status = if (isQueued) "PENDING" else "FAILED",
            region = region, nowMs = nowMs, zone = zone,
            numTurns = detail.number("numTurns"),
            engine = engine ?: detail.text("engine") ?: detail.text("provider"),
            signedIn = signedIn,
            task = !detail.text("taskId").isNullOrEmpty(),
            isAutoRetryError = isAutoRetryError,
        )
    }

    /** A session whose workspace's clone failed: it stays queued, and starts once a Retry's clone is done (web `cloneFailed`). */
    private fun cloneFailedCard(runnerName: String?, repository: String?, error: String?): Card {
        val machine = runnerName?.takeIf { it.isNotEmpty() } ?: "this runner"
        return Card("$machine couldn't clone ${repository?.takeIf { it.isNotEmpty() } ?: "this workspace's repository"}",
            "This run starts once the clone is done. Retry it, and your message goes as soon as the repository is there.",
            listOfNotNull(error?.trim()?.ifEmpty { null }),
            listOf(Action(Kind.RETRY_CLONE, "Retry the clone"), Action(Kind.OPEN_RUNNER, "Open the runner")), waitingFoot)
    }

    /** A machine-side reason is still this session's news only on a failed or queued run. */
    fun machineReasonStands(status: String?) = status == "FAILED" || status == "PENDING" || status == "QUEUED"

    /** What the runner said, in whichever key it used — blank counts as unsaid (`SourceRefusalDetail.said`). */
    fun said(detail: JsonObject?): String? = listOf(detail?.text("stderr"), detail?.text("reason")).firstNotNullOfOrNull { it?.trim()?.ifEmpty { null } }

    fun refusalCard(detail: JsonObject, runnerName: String? = null): Card? {
        val sourceState = detail.text("sourceState")
        val error = detail.text("error")?.trim().orEmpty()
        val match = if (error.isNotEmpty()) SOURCE_ERROR_CODE.matchEntire(error) else null
        val byCode = if (match != null && sourceState in RESOLVED_SOURCE_STATES && match.groupValues[1] in SOURCE_FIX_ACTIONS) {
            match.groupValues[1] to match.groupValues[2].trim()
        } else null
        if (sourceState != refusedState && byCode == null) return null
        val refusalDetail = detail.obj("sourceRefusalDetail")
        val code = detail.text("sourceRefusalCode") ?: byCode?.first
        val ref = detail.text("sourceRef") ?: refusalDetail?.text("ref")
        val fixAction = refusalDetail?.text("fixAction") ?: code?.let(SOURCE_FIX_ACTIONS::get)
        val reason = said(refusalDetail) ?: byCode?.second?.takeIf { it.isNotEmpty() }
        val status = detail.text("runStatus") ?: detail.text("status") ?: detail.text("runState")
        val hasTask = !detail.text("taskId").isNullOrEmpty()
        val actions = if (hasTask) listOf(Action(Kind.START_IT_AGAIN, startItAgain), Action(Kind.CHAT_ABOUT_THIS, chatAction))
        else listOf(Action(Kind.SEND_IT_AGAIN, "Send it again"), Action(Kind.CHAT_ABOUT_THIS, chatAction))
        val footer = if (hasTask) "No engine ran — the task is still open."
        else if (status == "FAILED") endedFoot else waitingFoot
        if (fixAction == "CLONE_WORKSPACE_REPO") {
            val machine = runnerName?.takeIf { it.isNotEmpty() } ?: "this runner"
            return Card("The work folder on $machine is not a git checkout of the project’s repository.",
                nextStep(fixAction, ref), listOfNotNull(code, ref, reason),
                listOf(Action(Kind.CHAT_ABOUT_THIS, chatAction)), footer)
        }
        val (why, body) = refusalProse(fixAction)
        return Card(why, body, listOfNotNull(code, ref, reason), actions, footer)
    }

    /** The two lines of prose, by the server's `fixAction` — never by the code, so explanation and advice cannot disagree. */
    fun refusalProse(fixAction: String?): Pair<String, String> = when (fixAction) {
        "FIX_REF" -> "Its baseline is a branch that doesn't exist yet" to "This project's integration line has not been created."
        "SYNC_INTEGRATION_LINE" -> "The line hasn't absorbed what the prerequisite landed" to
            "The commit this run needed has landed upstream, and this project's line has not caught up with it."
        "RESTORE_COMMIT" -> "This run's commit isn't in the runner's repository" to
            "The commit is pinned, so the machine that was going to start from it has to have it."
        "ENABLE_ISOLATION" -> "The runner couldn't make an isolated checkout" to
            "This run needed its own worktree on the pinned commit, and the workspace wouldn't give it one."
        "FIX_RUNNER_CHECKOUT" -> "The runner couldn't create or restore this run's checkout" to
            "A full disk or a stale path on that machine stopped it — nothing about the run's baseline is wrong."
        "BIND_CODEBASE" -> "This project has no repository bound to it" to
            "A task that produces code starts from a commit, and nothing says which repository this project's code lives in."
        "FIX_WORKSPACE_REPO" -> "This workspace's checkout isn't this project's repository" to
            "The run starts from the project's repository, and the machine it was handed checks out a different one."
        "RETRY_OR_FIX_CREDENTIALS" -> "The runner couldn't reach the repository" to
            "Asking the authority for this ref failed — the network or the credentials."
        "CLONE_WORKSPACE_REPO" -> "The work folder is not a git checkout of the project’s repository." to nextStep(fixAction, null)
        "FIX_WORKSPACE_REMOTE" -> "This checkout has no matching git remote" to
            "The project reads from a git remote that is not configured in this machine's checkout."
        "FIX_CODEBASE_CONFIG" -> "This project's repository binding isn't usable" to
            "A ref name or a commit in it is written in a form the server won't resolve."
        "UPGRADE_RUNNER" -> "This runner is too old to start from a pinned project commit." to
            "Update this runner before starting the run again."
        "START_NEW_RUN" -> "That baseline is closed to a second resolution, so this run cannot be restarted." to
            "Start a new run to resolve the baseline again."
        "ASSIGN_ON_FORK_RUNNER" -> "This task starts from a session's snapshot, which exists only on that session's machine." to
            "Assign this task to a workspace on the machine that holds the snapshot."
        "FORK_OUTSIDE_PROJECT" -> "This project starts every task from its own line, so a task cannot start from a session's snapshot here." to
            "Move the forked task outside this project, or land the forking session's work first."
        else -> "This run's baseline couldn't be resolved" to
            "The start stopped before an engine was given anything to do, and starting it again alone would meet the same refusal."
    }

    /** The server's own next step for a refusal (`dispatchRefusalNextStep`), which the project's blocker carries as its required
     * action. */
    fun nextStep(fixAction: String?, ref: String?): String {
        val again = "Until then, a new start meets the same refusal."
        val line = ref?.let { "the integration line ${branchName(it)}" } ?: "the line this run starts from"
        return when (fixAction) {
            "SYNC_INTEGRATION_LINE" -> "The dependency has landed — what is missing is its landed commit on ${line}: the dependency's work " +
                "reached upstream, and this line has not taken in upstream yet. Bring this line up to date with " +
                "upstream first (the main sync at the next task landing does that; if it cannot wait, merge upstream " +
                "into this line from its tip and push it back, with no rebase and no force push), then start it. " +
                "Until then, a new start meets the same refusal: it begins from the same tip and asks for the same " +
                "commits."
            "FIX_REF" -> "The repository had no ${ref?.let { "`$it`" } ?: "ref for this run to start from"} when " +
                "it was resolved: it does not exist yet, it was deleted, or it does not match the name in the " +
                "project's binding. Create it first (this project's first landing on this line creates it), or " +
                "change the binding's integrationRef to the one that exists, then start it. " + again
            "RESTORE_COMMIT" -> "The repository of the runner that runs it does not have the pinned commit: fetch or restore it " +
                "into that repository, then start it. " + again
            "ENABLE_ISOLATION" -> "The runner could not create a separate worktree at the pinned commit: check that " +
                "this workspace's workDir is a git repository and that worktree isolation is not turned off, " +
                "then start it. " + again
            "FIX_RUNNER_CHECKOUT" -> "The runner could not create or restore this run's checkout: its disk may be full, a stale " +
                "directory may be in the way at its worktree path, or `git worktree add` failed for the " +
                "reason in the runner's own words above. Free space or clear the stale path on that " +
                "machine, then start it. " + again
            "RETRY_OR_FIX_CREDENTIALS" -> "The runner could not reach the repository or its credentials were refused. Check the network " +
                "connection and the runner's git credentials for this repository, then start it. " + again
            "CLONE_WORKSPACE_REPO" -> "Clone the project repository into the work folder, point the workspace at a clone, or remove the project’s codebase binding."
            "FIX_WORKSPACE_REMOTE" -> "The checkout on this machine does not have the git remote this project reads from. Add the " +
                "missing remote in that checkout, choose another machine, or mark the task as not needing code, then start it. " + again
            else -> "Check the refusal details above, fix the repository or workspace setup, then start it. " + again
        }
    }

    /** The branch a full ref names; a ref outside `refs/heads/` comes back whole. */
    fun branchName(ref: String) = ref.removePrefix("refs/heads/")

    fun machineCard(error: String?, runnerName: String?, runnerVersion: String?, status: String? = "FAILED", region: JsonObject? = null,
        nowMs: Long = System.currentTimeMillis(), zone: ZoneId = ZoneId.systemDefault(),
        numTurns: Int? = null, engine: String? = null, signedIn: Boolean = false, task: Boolean = false,
        isAutoRetryError: (String) -> Boolean = { false }): Card? {
        val said = error?.trim().orEmpty()
        val machine = runnerName?.takeIf { it.isNotEmpty() } ?: "this runner"
        val isQueued = status == "PENDING" || status == "QUEUED"
        val isFailed = status == "FAILED"
        if (said.isEmpty() && !isFailed) return null
        // A task's run starts again as a new run of the task; an ordinary session's message goes again.
        val again = if (task) Action(Kind.START_IT_AGAIN, startItAgain) else Action(Kind.SEND_IT_AGAIN, "Send it again")
        // Before anything read by pattern: the region refusal is the only reason here with a code of its own, and the machine's name in
        // its sentence could hold any of the words the tests below look for (web `machineCause`).
        if (said.isNotEmpty() && ClaudeRegion.isRegionError(said)) return regionCard(said, machine, status, region, nowMs, zone)
        // Also before the patterns, for the path it quotes (web `PROJECT_CONFIG_REFUSED`). Orbit refused on purpose, and the same message
        // is refused the same way until the checkout or the mode changes, so sending it again is not offered. A run whose engine spoke
        // before the refusal did start, and a queued row can still carry the last run's: the transcript has the refusal.
        projectConfigRefused(said)?.let { named ->
            // Not a refusal: a usage limit or a retryable error is re-sent, on the transcript's auto-retry card. Of these sentences
            // that is a checkout the runner could not read, spelled here too for a caller that passes no [isAutoRetryError].
            if (said.startsWith("cannot safely inspect ") || isAutoRetryError(said)) return null
            if (!isFailed) return null
            return Card("Orbit refused to start Antigravity because of $named", said,
                actions = listOf(Action(Kind.OPEN_RUNNER, "Open the runner")), footer = waitingFoot)
        }
        // Next: the sentence quotes a path, and the words the tests below look for can be in a folder's name.
        if (said.isNotEmpty()) WORK_DIR_SENTENCE.find(said)?.let { match ->
            return Card("The working directory on $machine can’t be used", "", listOf(match.value),
                listOf(again, Action(Kind.OPEN_RUNNER, "Open the runner")), endedFoot)
        }
        val dsh = if (said.isNotEmpty()) DshRuntime.repair(said) else null
        if (dsh == DshRuntime.Repair.UNSUPPORTED_PLATFORM) {
            return Card("DeepSeek Harness can’t run on $machine",
                "DeepSeek Harness 0.2.0-rc.2 runs on Linux, macOS and Windows runners with Node 26 only. Move this work to a runner that can.",
                actions = listOf(Action(Kind.OPEN_RUNNER, "Open the runner")), footer = waitingFoot)
        }
        // An Antigravity or DeepSeek Harness engine repair has a card of its own: one fact, one card.
        if (said.isNotEmpty() && (antigravityRepair(said) || dsh != null)) return null
        if (said.lowercase().contains("offline")) return Card("The runner holding this session went offline",
            "$machine stopped reporting while this run was starting. Nothing was produced, and nothing was sent anywhere.",
            listOf(offlineLabel), listOf(again, Action(Kind.CHAT_ABOUT_THIS, chatAction)),
            "No engine ran — your message is still here.")
        if (said.lowercase().endsWith(" runtime not initialized")) return Card("The engine died before it could read your message",
            "$machine started the engine, and it stopped before reporting ready — nothing about your message caused it.",
            listOf(said), listOf(again, Action(Kind.OPEN_RUNNER, "Open the runner")),
            endedFoot)
        // Transient/quota/connection errors (including Cloudflare/ECONNRESET "Failed to authenticate") belong to AutoRetryCard.
        if (said.isNotEmpty() && isAutoRetryError(said)) return null
        if (said.isNotEmpty()) runnerUpgrade(said)?.let { (upgradeEngine, needs) ->
            return Card("Waiting for a newer runner",
                "$machine runs Orbit runner ${runnerVersion?.takeIf { it.isNotEmpty() } ?: "an unknown version"}; $upgradeEngine needs $needs. " +
                    "The runner updates itself when no session is running on it, and this run starts then.",
                actions = listOf(Action(Kind.OPEN_RUNNER, "Open the runner")), footer = "No engine ran — your message is still here.")
        }
        if (said.isNotEmpty() && UPGRADE_SENTENCE.containsMatchIn(said)) {
            return Card("Waiting for a newer runner",
                "$said The runner updates itself when no session is running on it, and this run starts then.",
                actions = listOf(Action(Kind.OPEN_RUNNER, "Open the runner")), footer = waitingFoot)
        }
        if (said.isNotEmpty() && isSignedOutError(said)) {
            val label = engineName(engine)
            val providers = Action(Kind.OPEN_PROVIDERS, "Open Machines & models")
            return if (signedIn && !isQueued) {
                val on = runnerName?.takeIf { it.isNotEmpty() }?.let { " on “$it”" }.orEmpty()
                Card("$label is signed in$on", if (task) "This runner is ready. Start it again to run the task."
                    else "This runner is ready. Send your message again to continue.", actions = listOf(again, providers),
                    footer = waitingFoot)
            } else {
                Card("$label needs authentication", said,
                    actions = listOf(providers, again),
                    footer = waitingFoot)
            }
        }
        if (said.isNotEmpty()) notInstalled(said)?.let { missingEngine ->
            return Card("$missingEngine isn't installed on $machine", if (isQueued) installWaitingAdvice else installAdvice,
                actions = listOf(Action(Kind.OPEN_RUNNER, "Open the runner")),
                footer = "No engine ran — your message is still here.")
        }
        if (said.isNotEmpty() && NOT_INSTALLED_SENTENCE.containsMatchIn(said)) {
            return Card("${engineName(engine)} isn't installed on $machine", if (isQueued) installWaitingAdvice else installAdvice,
                actions = listOf(Action(Kind.OPEN_RUNNER, "Open the runner")),
                footer = "No engine ran — your message is still here.")
        }
        if (isFailed && (numTurns ?: 0) == 0) return Card("The engine died before it could read your message",
            if (said.isNotEmpty()) "" else diedBodyFallback,
            lines = if (said.isNotEmpty()) listOf(said) else emptyList(),
            actions = listOf(again, Action(Kind.OPEN_RUNNER, "Open the runner")),
            footer = endedFoot)
        return null
    }

    /** The web card's two feet, word for word (`RunNeverStartedCard.tsx`'s `waitingFoot` and `endedFoot`): the region card's, whose
     * message still waits — or, from a control plane that predates the hold, whose run it failed. */
    const val waitingFoot = "No engine ran · your message is still here"
    const val endedFoot = "Ended · no engine ran · 0 turns"

    /**
     * An Anthropic-bound Claude turn this machine's runner refused because its connection to Anthropic is in a region Anthropic doesn't
     * offer Claude in (docs/claude-region-check-contract.md §9–§11): the control plane holds the session in the queue, with the refusal
     * in its error — the web's `regionUnsupported`, OrbitKit's `regionCard`, board 03's card.
     *
     * The code says which reason this is; the place comes from [region], never from the sentence. A runner whose region no longer reads
     * blocked — a check passed, the hold is about to release — keeps the server's own words, without the code, rather than a place it no
     * longer reports. A turn stopped by a confirmed flip ran: on a control plane that predates the hold it is a failed run whose engine
     * spoke, and its sentence stands in the transcript instead.
     */
    fun regionCard(error: String, machine: String, status: String?, region: JsonObject?, nowMs: Long, zone: ZoneId): Card? {
        if (status == "FAILED" && ClaudeRegion.isStoppedSentence(error)) return null
        val place = region?.takeIf(ClaudeRegion::blocked)?.text("name")?.takeIf { it.isNotEmpty() }
        val lines = mutableListOf<String>()
        val body = if (region != null && place != null) {
            // Ukraine's excluded regions carry their own code (UA-43): the country alone is a listed one.
            lines += ClaudeRegionCopy.claudeRegionSubject(region.text("regionCode") ?: region.text("country"))
            region.text("checkedAt")?.let { ClaudeRegion.checkTime(it, nowMs, zone) }?.let { at ->
                lines += ClaudeRegionCopy.claudeRegionChecked(at, place, region.flag("viaProxy"))
            }
            ClaudeRegionCopy.claudeRegionConnectionIsIn(machine, place)
        } else {
            lines += ClaudeRegionCopy.claudeRegionSubject(null)
            error.substring(error.indexOf(':') + 1).trim()
        }
        return Card(ClaudeRegionCopy.claudeRegionCantUseAnthropicOn(machine), body, lines,
            listOf(Action(Kind.OTHER_PROVIDER, ClaudeRegionCopy.CLAUDE_REGION_USE_ANOTHER_PROVIDER),
                Action(Kind.MOVE_SESSION, ClaudeRegionCopy.CLAUDE_REGION_MOVE_TO_ANOTHER_MACHINE),
                Action(Kind.CHECK_AGAIN, ClaudeRegionCopy.CLAUDE_REGION_CHECK_AGAIN)),
            // Held, the message is still queued; a control plane that predates the hold failed the run.
            if (status == "FAILED") endedFoot else waitingFoot,
            Link(ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS, ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS_URL))
    }

    /** The runner's refusal to start Antigravity on a checkout's own `.agents` configuration, and what it names: runner-go
     * `inspectAntigravityProjectConfig`'s three sentences, read as the web card reads them. */
    private val projectConfigSentences = listOf(
        Regex("""^Antigravity didn't start\. (.+) defines .+ that run outside this session's permission checks\."""),
        Regex("""^cannot safely inspect (the checkout's \.agents configuration): """),
        Regex("""^cannot safely inspect (.+[\\/]\.agents[\\/](?:hooks\.json|mcp_config\.json|plugins\.json|plugins)): """),
    )

    /** What an Antigravity `.agents` refusal names — the file, or the configuration as a whole — or null for any other error. */
    fun projectConfigRefused(error: String): String? = projectConfigSentences.firstNotNullOfOrNull { it.find(error)?.groupValues?.get(1) }

    fun notInstalled(error: String): String? {
        val at = error.indexOf(" isn't installed on this runner")
        return if (at <= 0) null else error.substring(0, at)
    }

    /** The engine and the release it wants, out of the server's claim sentences: "OpenCode requires Orbit runner 0.1.82 or newer;
     * update this runner first", and the unversioned twins. */
    fun runnerUpgrade(error: String): Pair<String, String>? {
        val suffix = "; update this runner first"
        if (!error.endsWith(suffix)) return null
        val marker = error.indexOf(" requires ")
        if (marker <= 0) return null
        val engine = error.substring(0, marker)
        val requirement = error.substring(marker + " requires ".length, error.length - suffix.length)
        val version = requirement.indexOf("Orbit runner ")
        if (version >= 0 && requirement.endsWith(" or newer")) {
            return engine to "${requirement.substring(version + "Orbit runner ".length, requirement.length - " or newer".length)} or newer"
        }
        return engine to "a newer release"
    }

    /** OrbitKit `EngineAuth.antigravityRepair`: the failures the Antigravity repair card answers. */
    fun antigravityRepair(message: String) = AntigravityRepair.of(message) != null

    /** OrbitKit `DshRuntime.repair`: the failures the DeepSeek Harness repair card answers. */
    fun dshRepair(message: String) = DshRuntime.repair(message) != null

    /** The project blocker's lines for a refused source (OrbitKit `ProjectPage.blockerSourceLines`): its code and ref on one line, then
     * the tasks it refuses, each by its title on the page or its id. Nothing for any other kind. */
    fun blockerSourceLines(blocker: JsonObject, titleFor: (String) -> String?): List<String> {
        if (blocker.text("kind") != unresolvedBlockerKind) return emptyList()
        val detail = blocker.obj("detail")
        return buildList {
            listOfNotNull(detail?.text("code"), detail?.text("ref")).filter { it.isNotEmpty() }.takeIf { it.isNotEmpty() }?.let { add(it.joinToString(" · ")) }
            detail?.strings("taskIds").orEmpty().forEach { id -> add(titleFor(id)?.takeIf { it.isNotEmpty() } ?: id) }
        }
    }
}
