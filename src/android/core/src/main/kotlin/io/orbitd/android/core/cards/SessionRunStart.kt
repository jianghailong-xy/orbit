package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonObject
import java.time.ZoneId

/**
 * The card a session draws when no engine ever ran on it (A08-5; iOS 698b707ea, OrbitKit `SessionRunStart`): "This run never started".
 * Two tiers, one card. A refused SOURCE (`sourceState == REFUSED`) is terminal, so the way on is a new run — "Start it again" — and
 * the card carries the code, the ref and the runner's own words the server wrote down, in the prose of its `fixAction`. A machine-side
 * reason (`error` on a failed or queued run) leaves the conversation resumable — "Send it again" — or waits on the runner. An
 * Antigravity or DeepSeek Harness engine that is missing or refusing to start is not claimed here: those have cards of their own. A
 * Claude turn the runner refused for its region (docs/claude-region-check-contract.md, board 03) is claimed before every reason read by
 * pattern, with its three ways out.
 */
object SessionRunStart {
    fun title(l10n: OrbitL10n = englishWords) = l10n.t(Projects.runnerNeverTitle)
    const val refusedState = "REFUSED"
    const val unresolvedBlockerKind = "SOURCE_UNRESOLVED"
    /** What the card says once the new run is on its way, as a catalog key. */
    const val startingAgain = Sessions.consoleMoreStartingRun
    /** What a press of "Chat about this" puts in the composer. */
    const val chatPrefix = "About this run: "

    /** The region check's three ways out (board 03) are OTHER_PROVIDER — the same Claude Code on a credential Anthropic isn't behind —
     * MOVE_SESSION, to a workspace on another machine, and CHECK_AGAIN, a check now. */
    enum class Kind { START_IT_AGAIN, SEND_IT_AGAIN, OPEN_RUNNER, CHAT_ABOUT_THIS, OTHER_PROVIDER, MOVE_SESSION, CHECK_AGAIN }
    data class Action(val kind: Kind, val label: String) {
        /** The press that answers the card, rather than the one that only looks around. */
        val primary: Boolean get() = kind == Kind.START_IT_AGAIN || kind == Kind.SEND_IT_AGAIN || kind == Kind.OTHER_PROVIDER
    }
    /** A page the body cites, linked after it (the region check's Supported regions): its words and where it goes. */
    data class Link(val label: String, val url: String)
    data class Card(val why: String, val body: String, val lines: List<String> = emptyList(), val actions: List<Action> = emptyList(),
        val footer: String? = null, val link: Link? = null)

    /** The card for a session whose engine never ran, read off its row ([detail], GET /sessions/:id), or null for one this card has
     * nothing to say about. [runnerName] and [runnerVersion] are the assigned runner's; [region] is where its Claude connection last came
     * out (the runner's `region` on GET /runners) — the place a region refusal names, never read out of its sentence. */
    fun card(detail: JsonObject, runnerName: String? = null, runnerVersion: String? = null, region: JsonObject? = null,
        nowMs: Long = System.currentTimeMillis(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = englishWords): Card? {
        refusalCard(detail.text("sourceState"), detail.text("sourceRefusalCode"), detail.obj("sourceRefusalDetail"), runnerName, l10n)?.let { return it }
        val status = detail.text("runStatus") ?: detail.text("status")
        if (!machineReasonStands(status)) return null
        return machineCard(detail.text("error"), runnerName, runnerVersion, status, region, nowMs, zone, l10n)
    }

    /** A machine-side reason is still this session's news only on a failed or queued run. */
    fun machineReasonStands(status: String?) = status == "FAILED" || status == "PENDING"

    /** What the runner said, in whichever key it used — blank counts as unsaid (`SourceRefusalDetail.said`). */
    fun said(detail: JsonObject?): String? = listOf(detail?.text("stderr"), detail?.text("reason")).firstNotNullOfOrNull { it?.trim()?.ifEmpty { null } }

    fun refusalCard(sourceState: String?, code: String?, detail: JsonObject?, runnerName: String? = null,
        l10n: OrbitL10n = englishWords): Card? {
        if (sourceState != refusedState) return null
        val fixAction = detail?.text("fixAction")
        if (fixAction == "CLONE_WORKSPACE_REPO") {
            return Card(l10n.t(Projects.runnerNeverNotCheckout, mapOf("machine" to machineName(runnerName, l10n))),
                nextStep(fixAction, detail?.text("ref"), l10n), listOfNotNull(code, said(detail)),
                listOf(Action(Kind.CHAT_ABOUT_THIS, chatAction(l10n))), l10n.t(Projects.runStartTaskFoot))
        }
        val (why, body) = refusalProse(fixAction, l10n)
        return Card(why, body, listOfNotNull(code, detail?.text("ref"), said(detail)),
            listOf(Action(Kind.START_IT_AGAIN, l10n.t(Projects.runnerNeverStartAgain)), Action(Kind.CHAT_ABOUT_THIS, chatAction(l10n))),
            l10n.t(Projects.runStartTaskFoot))
    }

    /** The two lines of prose, by the server's `fixAction` — never by the code, so explanation and advice cannot disagree. */
    fun refusalProse(fixAction: String?, l10n: OrbitL10n = englishWords): Pair<String, String> {
        val (why, body) = when (fixAction) {
            "FIX_REF" -> Projects.runStartFixRefWhy to Projects.runStartFixRefBody
            "SYNC_INTEGRATION_LINE" -> Projects.runStartSyncLineWhy to Projects.runStartSyncLineBody
            "RESTORE_COMMIT" -> Projects.runStartRestoreCommitWhy to Projects.runStartRestoreCommitBody
            "ENABLE_ISOLATION" -> Projects.runStartIsolationWhy to Projects.runStartIsolationBody
            "BIND_CODEBASE" -> Projects.runStartBindWhy to Projects.runStartBindBody
            "FIX_WORKSPACE_REPO" -> Projects.runStartWrongRepoWhy to Projects.runStartWrongRepoBody
            "RETRY_OR_FIX_CREDENTIALS" -> Projects.runStartCredentialsWhy to Projects.runStartCredentialsBody
            "CLONE_WORKSPACE_REPO" -> Projects.projectRefusedNoCheckout to Projects.taskRefusalCloneRepo
            "FIX_WORKSPACE_REMOTE" -> Projects.runStartRemoteWhy to Projects.runStartRemoteBody
            "FIX_CODEBASE_CONFIG" -> Projects.runStartConfigWhy to Projects.runStartConfigBody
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
        "RETRY_OR_FIX_CREDENTIALS" to Projects.taskRefusalCredentials, "CLONE_WORKSPACE_REPO" to Projects.taskRefusalCloneRepo,
        "FIX_WORKSPACE_REMOTE" to Projects.taskRefusalFixRemote, "BIND_CODEBASE" to Projects.taskRefusalBindCodebase,
        "FIX_WORKSPACE_REPO" to Projects.taskRefusalFixRepo, "UPGRADE_RUNNER" to Projects.taskRefusalUpgradeRunner,
        "START_NEW_RUN" to Projects.taskRefusalNewRun, "FIX_CODEBASE_CONFIG" to Projects.taskRefusalFixConfig,
        "ASSIGN_ON_FORK_RUNNER" to Projects.taskRefusalForkRunner, "FORK_OUTSIDE_PROJECT" to Projects.taskRefusalForkOutside)

    /** The branch a full ref names; a ref outside `refs/heads/` comes back whole. */
    fun branchName(ref: String) = ref.removePrefix("refs/heads/")

    fun machineCard(error: String?, runnerName: String?, runnerVersion: String?, status: String? = "FAILED", region: JsonObject? = null,
        nowMs: Long = System.currentTimeMillis(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = englishWords): Card? {
        val said = error?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val machine = machineName(runnerName, l10n)
        val named = mapOf("machine" to machine)
        val sendAgain = Action(Kind.SEND_IT_AGAIN, l10n.t(Projects.runnerNeverSendAgain))
        val openRunner = Action(Kind.OPEN_RUNNER, l10n.t(Projects.runnerNeverOpenRunner))
        val messageFoot = l10n.t(Projects.runStartMessageFoot)
        // Before anything read by pattern: the region refusal is the only reason here with a code of its own, and the machine's name in
        // its sentence could hold any of the words the tests below look for (web `machineCause`).
        if (ClaudeRegion.isRegionError(said)) return regionCard(said, machine, status, region, nowMs, zone, l10n)
        // An Antigravity or DeepSeek Harness engine repair has a card of its own: one fact, one card.
        if (antigravityRepair(said) || dshRepair(said)) return null
        if (said.lowercase().contains("offline")) return Card(l10n.t(Projects.runnerNeverOffline),
            l10n.t(Projects.runnerNeverOfflineBody, named), listOf(l10n.t(Sessions.consoleDisconnectedTip)),
            listOf(sendAgain, Action(Kind.CHAT_ABOUT_THIS, chatAction(l10n))), messageFoot)
        if (said.lowercase().endsWith(" runtime not initialized")) return Card(l10n.t(Projects.runnerNeverDied),
            l10n.t(Projects.runStartDiedBody, named), listOf(said), listOf(sendAgain, openRunner), l10n.t(endedFoot))
        runnerUpgrade(said, l10n)?.let { (engine, needs) ->
            val version = runnerVersion?.takeIf { it.isNotEmpty() } ?: l10n.t(Sessions.transcriptUnknownVersion)
            return Card(l10n.t(Sessions.transcriptWaitingNewerRunner),
                l10n.t(Projects.runStartUpgradeBody, named + mapOf("version" to version, "engine" to engine, "needs" to needs)),
                actions = listOf(openRunner), footer = messageFoot)
        }
        notInstalled(said)?.let { engine ->
            return Card(l10n.t(Projects.runStartNotInstalled, named + ("engine" to engine)), l10n.t(Sessions.transcriptInstallFromMachines),
                actions = listOf(openRunner), footer = messageFoot)
        }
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
