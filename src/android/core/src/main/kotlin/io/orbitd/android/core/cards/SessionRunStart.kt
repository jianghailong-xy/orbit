package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.protocol.SessionFacts
import io.orbitd.android.core.realtime.sameId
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
    fun title(l10n: OrbitL10n = englishWords) = l10n.t(Projects.runnerNeverTitle)
    const val refusedState = "REFUSED"
    const val unresolvedBlockerKind = "SOURCE_UNRESOLVED"
    /** What the card says once the new run is on its way, as a catalog key. */
    const val startingAgain = Sessions.consoleMoreStartingRun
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

    private fun engineName(engine: String?, l10n: OrbitL10n = englishWords): String =
        engine?.let(ENGINE_NAMES::get) ?: l10n.t(Projects.runnerNeverThisEngine)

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
        val footer: String? = null, val link: Link? = null,
        /** What the card is headed, where that is not that the run never started ([title]). */
        val title: String? = null)

    /** The card for a session whose engine never ran, read off its row ([detail], GET /sessions/:id), or null for one this card has
     * nothing to say about. [runnerName] and [runnerVersion] are the assigned runner's; [region] is where its Claude connection last came
     * out (the runner's `region` on GET /runners) — the place a region refusal names, never read out of its sentence. [cloneRepository]
     * is the `owner/name` its workspace clones, for a run its failed clone holds. */
    fun card(detail: JsonObject, runnerName: String? = null, runnerVersion: String? = null, region: JsonObject? = null,
        nowMs: Long = System.currentTimeMillis(), zone: ZoneId = ZoneId.systemDefault(),
        engine: String? = null, signedIn: Boolean = false, queuedReason: String? = null, cloneRepository: String? = null,
        isAutoRetryError: (String) -> Boolean = { false }, readerId: String? = null, l10n: OrbitL10n = englishWords): Card? {
        if (SessionFacts.waitingOn(detail) == "HOLD" && SessionFacts.holdReason(detail) == "NO_TEAM_KEY") return null
        refusalCard(detail, runnerName, l10n)?.let { return it }
        val status = detail.text("runStatus") ?: detail.text("status")
        val runState = detail.text("runState")
        val isQueued = status == "PENDING" || status == "QUEUED" || runState == "QUEUED"
        val isFailed = status == "FAILED" || (status == null && runState == "FAILED")
        if (!isFailed && !isQueued) return null
        if (isQueued) memberLoginCard(detail, readerId, l10n)?.let { return it }
        if (isFailed && detail.text("engineStartedAt") != null) return null
        if (isRetryPending(detail.text("retryAt"), nowMs)) return null
        val effectiveQueuedReason = queuedReason ?: detail.text("queuedReason")
        if (isQueued && effectiveQueuedReason in QUEUED_WAIT_GATES) return null
        if (isQueued && effectiveQueuedReason == CLONE_FAILED_GATE)
            return cloneFailedCard(runnerName, cloneRepository, detail.obj("workspace")?.text("cloneError"), l10n)
        return machineCard(
            detail.text("error"), runnerName, runnerVersion,
            status = if (isQueued) "PENDING" else "FAILED",
            region = region, nowMs = nowMs, zone = zone,
            numTurns = detail.number("numTurns"),
            engine = engine ?: detail.text("engine") ?: detail.text("provider"),
            signedIn = signedIn,
            task = !detail.text("taskId").isNullOrEmpty(),
            isAutoRetryError = isAutoRetryError,
            l10n = l10n,
        )
    }

    /** The sentence a team's session waits with that has no login of its requester's (apiserver providers/runner-logins.ts). */
    private val NO_LOGIN_OF_THEIRS = Regex("""^Not signed in to .+ on this runner\. A session runs only on a login of the member who asked for it, """)

    /** A team's session held until the member who asked for it signs in on its runner (docs/team-design.md §6.2): the server's sentence in
     * the reader's language (one this build does not know as it stands), and the way to that runner for that member alone ([readerId]), where their signing in is what ends the wait. Nobody
     * else can end it, and nothing here is to be sent again: the message still waits. */
    private fun memberLoginCard(detail: JsonObject, readerId: String?, l10n: OrbitL10n): Card? {
        val said = detail.text("error")?.trim()?.takeIf(NO_LOGIN_OF_THEIRS::containsMatchIn) ?: return null
        val named = NoLoginHere.of(said)
        val signInHelps = named?.signInHelps ?: ("once they sign in on the runner's page" in said)
        val theirs = readerId != null && sameId(detail.text("requestedById"), readerId) && signInHelps
        return Card("", named?.text(l10n) ?: said,
            actions = listOf(Action(Kind.OPEN_RUNNER, l10n.t(Projects.runnerNeverOpenRunner))).filter { theirs }, title = l10n.t(Sessions.noLoginHereTitle))
    }

    /** A session whose workspace's clone failed: it stays queued, and starts once a Retry's clone is done (web `cloneFailed`). */
    private fun cloneFailedCard(runnerName: String?, repository: String?, error: String?, l10n: OrbitL10n = englishWords): Card {
        val machine = machineName(runnerName, l10n)
        val repo = repository?.takeIf { it.isNotEmpty() }
        val why = if (repo != null) l10n.t(Projects.runnerNeverCloneFailed, mapOf("machine" to machine, "repository" to repo))
            else l10n.t(Projects.runnerNeverCloneFailedUnnamed, mapOf("machine" to machine))
        return Card(why, l10n.t(Projects.runnerNeverCloneBody),
            listOfNotNull(error?.trim()?.ifEmpty { null }),
            listOf(Action(Kind.RETRY_CLONE, l10n.t(Projects.runnerNeverRetryClone)),
                Action(Kind.OPEN_RUNNER, l10n.t(Projects.runnerNeverOpenRunner))),
            l10n.t(waitingFoot))
    }

    /** A machine-side reason is still this session's news only on a failed or queued run. */
    fun machineReasonStands(status: String?) = status == "FAILED" || status == "PENDING" || status == "QUEUED"

    /** What the runner said, in whichever key it used — blank counts as unsaid (`SourceRefusalDetail.said`). */
    fun said(detail: JsonObject?): String? = listOf(detail?.text("stderr"), detail?.text("reason")).firstNotNullOfOrNull { it?.trim()?.ifEmpty { null } }

    fun refusalCard(detail: JsonObject, runnerName: String? = null, l10n: OrbitL10n = englishWords): Card? {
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
        val actions = if (hasTask) listOf(Action(Kind.START_IT_AGAIN, l10n.t(Projects.runnerNeverStartAgain)), Action(Kind.CHAT_ABOUT_THIS, chatAction(l10n)))
        else listOf(Action(Kind.SEND_IT_AGAIN, l10n.t(Projects.runnerNeverSendAgain)), Action(Kind.CHAT_ABOUT_THIS, chatAction(l10n)))
        val footer = if (hasTask) l10n.t(Projects.runStartTaskFoot)
        else l10n.t(if (status == "FAILED") endedFoot else waitingFoot)
        if (fixAction == "CLONE_WORKSPACE_REPO") {
            return Card(l10n.t(Projects.runnerNeverNotCheckout, mapOf("machine" to machineName(runnerName, l10n))),
                nextStep(fixAction, ref, l10n), listOfNotNull(code, ref, reason),
                listOf(Action(Kind.CHAT_ABOUT_THIS, chatAction(l10n))), footer)
        }
        val (why, body) = refusalProse(fixAction, l10n)
        return Card(why, body, listOfNotNull(code, ref, reason), actions, footer)
    }

    /** The two lines of prose, by the server's `fixAction` — never by the code, so explanation and advice cannot disagree. */
    fun refusalProse(fixAction: String?, l10n: OrbitL10n = englishWords): Pair<String, String> {
        val (why, body) = when (fixAction) {
            "FIX_REF" -> Projects.runStartFixRefWhy to Projects.runStartFixRefBody
            "SYNC_INTEGRATION_LINE" -> Projects.runStartSyncLineWhy to Projects.runStartSyncLineBody
            "RESTORE_COMMIT" -> Projects.runStartRestoreCommitWhy to Projects.runStartRestoreCommitBody
            "ENABLE_ISOLATION" -> Projects.runStartIsolationWhy to Projects.runStartIsolationBody
            "FIX_RUNNER_CHECKOUT" -> Projects.runStartRunnerCheckoutWhy to Projects.runStartRunnerCheckoutBody
            "BIND_CODEBASE" -> Projects.runStartBindWhy to Projects.runStartBindBody
            "FIX_WORKSPACE_REPO" -> Projects.runStartWrongRepoWhy to Projects.runStartWrongRepoBody
            "RETRY_OR_FIX_CREDENTIALS" -> Projects.runStartCredentialsWhy to Projects.runStartCredentialsBody
            "CLONE_WORKSPACE_REPO" -> Projects.projectRefusedNoCheckout to Projects.taskRefusalCloneRepo
            "FIX_WORKSPACE_REMOTE" -> Projects.runStartRemoteWhy to Projects.runStartRemoteBody
            "FIX_CODEBASE_CONFIG" -> Projects.runStartConfigWhy to Projects.runStartConfigBody
            "UPGRADE_RUNNER" -> Projects.projectRefusedOldRunner to Projects.runStartUpgradeRunnerBody
            "START_NEW_RUN" -> Projects.projectRefusedClosedBaseline to Projects.runStartNewRunBody
            "ASSIGN_ON_FORK_RUNNER" -> Projects.projectRefusedForkRunner to Projects.runStartForkRunnerBody
            "FORK_OUTSIDE_PROJECT" -> Projects.projectRefusedForkOutside to Projects.runStartForkOutsideBody
            else -> Projects.runStartDefaultWhy to Projects.runStartDefaultBody
        }
        return l10n.t(why) to l10n.t(body)
    }

    /** The server's own next step for a refusal (`dispatchRefusalNextStep`), which the project's blocker carries as its required
     * action. */
    fun nextStep(fixAction: String?, ref: String?, l10n: OrbitL10n = englishWords): String = when (fixAction) {
        "SYNC_INTEGRATION_LINE" -> l10n.t(Projects.taskRefusalSyncLine, mapOf("line" to
            (ref?.let { l10n.t(Projects.taskRefusalLineNamed, mapOf("ref" to branchName(it))) } ?: l10n.t(Projects.taskRefusalLineUnnamed))))
        "FIX_REF" -> ref?.let { l10n.t(Projects.taskRefusalFixRef, mapOf("ref" to it)) } ?: l10n.t(Projects.taskRefusalFixRefUnnamed)
        else -> l10n.t(NEXT_STEPS[fixAction] ?: Projects.taskRefusalDefault)
    }
    private val NEXT_STEPS = mapOf(
        "RESTORE_COMMIT" to Projects.taskRefusalRestoreCommit, "ENABLE_ISOLATION" to Projects.taskRefusalEnableIsolation,
        "FIX_RUNNER_CHECKOUT" to Projects.taskRefusalRunnerCheckout,
        "RETRY_OR_FIX_CREDENTIALS" to Projects.taskRefusalCredentials, "CLONE_WORKSPACE_REPO" to Projects.taskRefusalCloneRepo,
        "FIX_WORKSPACE_REMOTE" to Projects.taskRefusalFixRemote, "BIND_CODEBASE" to Projects.taskRefusalBindCodebase,
        "FIX_WORKSPACE_REPO" to Projects.taskRefusalFixRepo, "UPGRADE_RUNNER" to Projects.taskRefusalUpgradeRunner,
        "START_NEW_RUN" to Projects.taskRefusalNewRun, "FIX_CODEBASE_CONFIG" to Projects.taskRefusalFixConfig,
        "ASSIGN_ON_FORK_RUNNER" to Projects.taskRefusalForkRunner, "FORK_OUTSIDE_PROJECT" to Projects.taskRefusalForkOutside)

    /** The branch a full ref names; a ref outside `refs/heads/` comes back whole. */
    fun branchName(ref: String) = ref.removePrefix("refs/heads/")

    fun machineCard(error: String?, runnerName: String?, runnerVersion: String?, status: String? = "FAILED", region: JsonObject? = null,
        nowMs: Long = System.currentTimeMillis(), zone: ZoneId = ZoneId.systemDefault(),
        numTurns: Int? = null, engine: String? = null, signedIn: Boolean = false, task: Boolean = false,
        isAutoRetryError: (String) -> Boolean = { false }, l10n: OrbitL10n = englishWords): Card? {
        val said = error?.trim().orEmpty()
        val machine = machineName(runnerName, l10n)
        val named = mapOf("machine" to machine)
        val isQueued = status == "PENDING" || status == "QUEUED"
        val isFailed = status == "FAILED"
        if (said.isEmpty() && !isFailed) return null
        // A task's run starts again as a new run of the task; an ordinary session's message goes again.
        val again = if (task) Action(Kind.START_IT_AGAIN, l10n.t(Projects.runnerNeverStartAgain))
            else Action(Kind.SEND_IT_AGAIN, l10n.t(Projects.runnerNeverSendAgain))
        val openRunner = Action(Kind.OPEN_RUNNER, l10n.t(Projects.runnerNeverOpenRunner))
        val messageFoot = l10n.t(Projects.runStartMessageFoot)
        // Before anything read by pattern: the region refusal is the only reason here with a code of its own, and the machine's name in
        // its sentence could hold any of the words the tests below look for (web `machineCause`).
        if (said.isNotEmpty() && ClaudeRegion.isRegionError(said)) return regionCard(said, machine, status, region, nowMs, zone, l10n)
        // Also before the patterns, for the path it quotes (web `PROJECT_CONFIG_REFUSED`). Orbit refused on purpose, and the same message
        // is refused the same way until the checkout or the mode changes, so sending it again is not offered. A run whose engine spoke
        // before the refusal did start, and a queued row can still carry the last run's: the transcript has the refusal.
        projectConfigRefused(said)?.let { named ->
            // Not a refusal: a usage limit or a retryable error is re-sent, on the transcript's auto-retry card. Of these sentences
            // that is a checkout the runner could not read, spelled here too for a caller that passes no [isAutoRetryError].
            if (said.startsWith("cannot safely inspect ") || isAutoRetryError(said)) return null
            if (!isFailed) return null
            return Card(l10n.t(Projects.runnerNeverProjectConfig, mapOf("name" to named)), said,
                actions = listOf(Action(Kind.OPEN_RUNNER, l10n.t(Projects.runnerNeverOpenRunner))), footer = l10n.t(waitingFoot))
        }
        // Next: the sentence quotes a path, and the words the tests below look for can be in a folder's name.
        if (said.isNotEmpty()) WORK_DIR_SENTENCE.find(said)?.let { match ->
            return Card(l10n.t(Projects.runnerNeverWorkDir, named), "", listOf(match.value),
                listOf(again, openRunner), l10n.t(endedFoot))
        }
        val dsh = if (said.isNotEmpty()) DshRuntime.repair(said) else null
        if (dsh == DshRuntime.Repair.UNSUPPORTED_PLATFORM) {
            return Card(l10n.t(Projects.runnerNeverDshCantRun, named),
                l10n.t(Sessions.transcriptDshUnsupportedDesc),
                actions = listOf(openRunner), footer = l10n.t(waitingFoot))
        }
        // An Antigravity or DeepSeek Harness engine repair has a card of its own: one fact, one card.
        if (said.isNotEmpty() && (antigravityRepair(said) || dsh != null)) return null
        if (said.lowercase().contains("offline")) return Card(l10n.t(Projects.runnerNeverOffline),
            l10n.t(Projects.runnerNeverOfflineBody, named), listOf(l10n.t(Sessions.consoleDisconnectedTip)),
            listOf(again, Action(Kind.CHAT_ABOUT_THIS, chatAction(l10n))), messageFoot)
        if (said.lowercase().endsWith(" runtime not initialized")) return Card(l10n.t(Projects.runnerNeverDied),
            l10n.t(Projects.runStartDiedBody, named), listOf(said), listOf(again, openRunner), l10n.t(endedFoot))
        // Transient/quota/connection errors (including Cloudflare/ECONNRESET "Failed to authenticate") belong to AutoRetryCard.
        if (said.isNotEmpty() && isAutoRetryError(said)) return null
        if (said.isNotEmpty()) runnerUpgrade(said, l10n)?.let { (upgradeEngine, needs) ->
            val version = runnerVersion?.takeIf { it.isNotEmpty() } ?: l10n.t(Sessions.transcriptUnknownVersion)
            return Card(l10n.t(Sessions.transcriptWaitingNewerRunner),
                l10n.t(Projects.runStartUpgradeBody, named + mapOf("version" to version, "engine" to upgradeEngine, "needs" to needs)),
                actions = listOf(openRunner), footer = messageFoot)
        }
        if (said.isNotEmpty() && UPGRADE_SENTENCE.containsMatchIn(said)) {
            return Card(l10n.t(Sessions.transcriptWaitingNewerRunner),
                "$said ${l10n.t(Projects.runnerNeverUpgradeClause)}",
                actions = listOf(openRunner), footer = l10n.t(waitingFoot))
        }
        if (said.isNotEmpty() && isSignedOutError(said)) {
            val label = engineName(engine, l10n)
            val providers = Action(Kind.OPEN_PROVIDERS, l10n.t(Sessions.consoleManagedOpenMachines))
            return if (signedIn && !isQueued) {
                val why = runnerName?.takeIf { it.isNotEmpty() }?.let {
                    l10n.t(Projects.runnerNeverSignedInOn, mapOf("engine" to label, "machine" to it))
                } ?: l10n.t(Projects.runnerNeverSignedIn, mapOf("engine" to label))
                Card(why, l10n.t(if (task) Projects.runnerNeverReadyStart else Projects.runnerNeverReadySend),
                    actions = listOf(again, providers), footer = l10n.t(waitingFoot))
            } else {
                Card(l10n.t(Projects.runnerNeverNeedsAuth, mapOf("engine" to label)), said,
                    actions = listOf(providers, again), footer = l10n.t(waitingFoot))
            }
        }
        val installBody = l10n.t(if (isQueued) Projects.runnerNeverInstallWaiting else Sessions.transcriptInstallFromMachines)
        if (said.isNotEmpty()) notInstalled(said)?.let { missingEngine ->
            return Card(l10n.t(Projects.runStartNotInstalled, named + ("engine" to missingEngine)), installBody,
                actions = listOf(openRunner), footer = messageFoot)
        }
        if (said.isNotEmpty() && NOT_INSTALLED_SENTENCE.containsMatchIn(said)) {
            return Card(l10n.t(Projects.runStartNotInstalled, named + ("engine" to engineName(engine, l10n))), installBody,
                actions = listOf(openRunner), footer = messageFoot)
        }
        if (isFailed && (numTurns ?: 0) == 0) return Card(l10n.t(Projects.runnerNeverDied),
            if (said.isNotEmpty()) "" else l10n.t(Projects.runnerNeverDiedBody),
            lines = if (said.isNotEmpty()) listOf(said) else emptyList(),
            actions = listOf(again, openRunner),
            footer = l10n.t(endedFoot))
        return null
    }

    /** The web card's two feet, word for word (`RunNeverStartedCard.tsx`'s `waitingFoot` and `endedFoot`): the region card's, whose
     * message still waits — or, from a control plane that predates the hold, whose run it failed. Catalog keys. */
    const val waitingFoot = Projects.runnerNeverWaitingFoot
    const val endedFoot = Projects.runnerNeverEndedFoot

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
    fun regionCard(error: String, machine: String, status: String?, region: JsonObject?, nowMs: Long, zone: ZoneId,
        l10n: OrbitL10n = englishWords): Card? {
        if (status == "FAILED" && ClaudeRegion.isStoppedSentence(error)) return null
        val place = region?.takeIf(ClaudeRegion::blocked)?.text("name")?.takeIf { it.isNotEmpty() }
        val lines = mutableListOf<String>()
        val body = if (region != null && place != null) {
            // Ukraine's excluded regions carry their own code (UA-43): the country alone is a listed one.
            lines += ClaudeRegionCopy.claudeRegionSubject(region.text("regionCode") ?: region.text("country"))
            region.text("checkedAt")?.let { ClaudeRegion.checkTime(it, nowMs, zone, l10n) }?.let { at ->
                lines += ClaudeRegionCopy.claudeRegionChecked(at, place, region.flag("viaProxy"), l10n)
            }
            ClaudeRegionCopy.claudeRegionConnectionIsIn(machine, place, l10n)
        } else {
            lines += ClaudeRegionCopy.claudeRegionSubject(null)
            error.substring(error.indexOf(':') + 1).trim()
        }
        return Card(ClaudeRegionCopy.claudeRegionCantUseAnthropicOn(machine, l10n), body, lines,
            listOf(Action(Kind.OTHER_PROVIDER, ClaudeRegionCopy.useAnotherProvider(l10n)),
                Action(Kind.MOVE_SESSION, ClaudeRegionCopy.moveToAnotherMachine(l10n)),
                Action(Kind.CHECK_AGAIN, ClaudeRegionCopy.checkAgain(l10n))),
            // Held, the message is still queued; a control plane that predates the hold failed the run.
            l10n.t(if (status == "FAILED") endedFoot else waitingFoot),
            Link(ClaudeRegionCopy.supportedRegions(l10n), ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS_URL))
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
    fun runnerUpgrade(error: String, l10n: OrbitL10n = englishWords): Pair<String, String>? {
        val suffix = "; update this runner first"
        if (!error.endsWith(suffix)) return null
        val marker = error.indexOf(" requires ")
        if (marker <= 0) return null
        val engine = error.substring(0, marker)
        val requirement = error.substring(marker + " requires ".length, error.length - suffix.length)
        val version = requirement.indexOf("Orbit runner ")
        if (version >= 0 && requirement.endsWith(" or newer")) {
            return engine to l10n.t(Projects.runStartVersionOrNewer,
                mapOf("version" to requirement.substring(version + "Orbit runner ".length, requirement.length - " or newer".length)))
        }
        return engine to l10n.t(Projects.runStartNewerRelease)
    }

    /** What the card calls the session's machine. */
    fun machineName(name: String?, l10n: OrbitL10n = englishWords) = name?.takeIf { it.isNotEmpty() } ?: l10n.t(Sessions.transcriptThisRunner)

    fun chatAction(l10n: OrbitL10n = englishWords) = l10n.t(Sessions.ownerRequestChat)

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
