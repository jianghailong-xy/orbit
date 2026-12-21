package io.orbitd.android.core.cards

import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Notifications
import io.orbitd.android.core.i18n.generated.Server
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

/*
 * Owner requests: what a session has asked the account owner to do (apiserver `owner-requests`; web lib/ownerRequests.ts and
 * components/OwnerRequestCard.tsx). One door (`/owner-requests`) is read for the card in the conversation that asked, where each
 * request is seen and answered.
 */

@Serializable
data class OwnerRequestOption(val label: String, val description: String? = null)

@Serializable
data class OwnerRequestStep(val text: String, val command: String? = null, val link: String? = null)

@Serializable
data class OwnerRequestSecretSpec(val name: String, val runnerId: String? = null, val envVar: String? = null, val filePath: String? = null)

/** One key of a SECRET request: its label and where it goes. A request asking for several lists them in `secretSpecs`. */
@Serializable
data class OwnerRequestSecretKey(val name: String, val envVar: String? = null, val filePath: String? = null)

/** The request's latest secret grant: where the key it delivered stands. Never the value or anything derived from it. */
@Serializable
data class OwnerRequestSecretGrant(val state: String, val endReason: String? = null, val exposure: String? = null,
    val expiresAt: String? = null, val deliveredAt: String? = null, val removedAt: String? = null, val removalNote: String? = null,
    val runnerOnline: Boolean = false, val runnerLastSeenAt: String? = null,
    /** How many keys the owner entered: one grant per key, moving together. Absent from an older server. */
    val keyCount: Int? = null,
    /** A multi-key request whose delivery failed: the env var or path of the key that did not reach the runner. */
    val failedKey: String? = null)

@Serializable
data class OwnerRequestAnswer(val option: Int? = null, val text: String? = null,
    /** WIKI_CREATE once DONE: the wiki made, by id and name. */
    val spaceId: String? = null, val name: String? = null,
    /** GIT_IDENTITY once DONE: [name] and [email], the git identity saved to the repository. */
    val email: String? = null,
    /** CHANGE once DONE: the value written, and the one the runner held just before. */
    val applied: Int? = null, val actualBefore: Int? = null)

/** CHANGE: `owner_request.change_spec`, written by the server when the request is filed. [before] is the value then. */
@Serializable
data class OwnerRequestChangeSpec(val runnerId: String, val field: String = "maxConcurrent", val requested: Int, val before: Int)

@Serializable
data class OwnerRequest(
    val id: String,
    val kind: String,
    val state: String,
    val title: String,
    val why: String = "",
    val blocksTaskIds: List<String> = emptyList(),
    val ifUnanswered: String? = null,
    val options: List<OwnerRequestOption>? = null,
    val recommendedOption: Int? = null,
    val steps: List<OwnerRequestStep>? = null,
    val secretSpec: OwnerRequestSecretSpec? = null,
    /** SECRET: every key the request asks for, the first being [secretSpec]. More than one draws the multi-key card. */
    val secretSpecs: List<OwnerRequestSecretKey>? = null,
    /** SECRET: what ends the key (design §6.1) — its task, or, for a session with no task, the session. */
    val secretScope: String? = null,
    val secretGrant: OwnerRequestSecretGrant? = null,
    /** CHANGE: the runner setting asked for, and its value when it was asked. */
    val changeSpec: OwnerRequestChangeSpec? = null,
    val verifyHint: String? = null,
    /** WIKI_CREATE: the repository the wiki is asked for, and the asking session's workspace it would read it from. */
    val repoUrlNorm: String? = null,
    val workspaceId: String? = null,
    /** SETTINGS_CHANGE: `{changes: [{key, from, to, tier}]}`; read with [SettingsFromConversation.entries]. */
    val payload: JsonElement? = null,
    /** BROWSER_SIGN_IN: the site to sign in to, the Orbit Cloud runner whose browser it is, and the asking session's title. */
    val browserSite: String? = null,
    val browserRunnerId: String? = null,
    val askedBySessionTitle: String? = null,
    val expiresAt: String? = null,
    val askedBySessionId: String = "",
    val projectId: String? = null,
    val resolvedAt: String? = null,
    val resolvedByUserId: String? = null,
    val resolvedBySessionId: String? = null,
    val resolutionNote: String? = null,
    val answer: OwnerRequestAnswer? = null,
    val resolvedClient: String? = null,
    /** The agent-written fields in the owner's language (Settings › Translation; `OwnerCardTranslation`); absent until translated. */
    val translation: JsonElement? = null,
    val createdAt: String,
) {
    val pending get() = state == OwnerRequests.PENDING
}

@Serializable
data class OwnerRequestList(val requests: List<OwnerRequest> = emptyList())

/** A saved account secret, by label only: no route returns a value. */
@Serializable
data class AccountSecret(val id: String, val label: String)

@Serializable
data class AccountSecretList(val secrets: List<AccountSecret> = emptyList())

object OwnerRequests {
    const val PENDING = "PENDING"
    const val DECISION = "DECISION"
    const val SECRET = "SECRET"
    const val MANUAL_STEP = "MANUAL_STEP"
    const val CONFIRM = "CONFIRM"
    /** An agent asking the owner to create a wiki for its workspace's repository (docs/wiki-explicit-creation-design.md §3.6). */
    const val WIKI_CREATE = "WIKI_CREATE"
    /** An agent proposing changes to the owner's own Settings (docs/settings-from-conversation-design.md §5.1). */
    const val SETTINGS_CHANGE = "SETTINGS_CHANGE"
    /** An agent proposing a runner's Max Concurrent, which the owner applies with one press (docs/design/owner-request-change.md). */
    const val CHANGE = "CHANGE"
    /** An agent asking the owner to reopen a settled project (docs/project-reopen-request-design.md §6). */
    const val PROJECT_REOPEN = "PROJECT_REOPEN"
    /** The server asking for the git name and email a paused unattended write needs in one repository on one runner. */
    const val GIT_IDENTITY = "GIT_IDENTITY"
    /** A project coordinator proposing an edit to the sealed ProjectLandingPolicy (agent-first-landing.md §9.3, §10.3). */
    const val LANDING_POLICY_CHANGE = "LANDING_POLICY_CHANGE"
    val kinds = setOf(DECISION, SECRET, MANUAL_STEP, CONFIRM, WIKI_CREATE, SETTINGS_CHANGE, BROWSER_SIGN_IN, CHANGE, PROJECT_REOPEN, GIT_IDENTITY, LANDING_POLICY_CHANGE)
    /** An agent asking the owner to sign in to a site in the Orbit Cloud runner's browser. I'm signed in answers it, on the card or the browser tab. */
    const val BROWSER_SIGN_IN = "BROWSER_SIGN_IN"

    /** The BROWSER_SIGN_IN card's words (web `BROWSER_SIGN_IN_COPY`). */
    const val browserSignInEyebrow = "Sign in needed · Orbit Cloud browser"
    const val browserSignInNote = "You sign in yourself; Orbit never sees your password. The login stays on this runner, and every agent on it can use it."
    const val notNow = "Not now"
    const val imSignedIn = "I’m signed in"
    fun fromSession(title: String) = "From session $title"
    fun signedIn(site: String) = "Signed in to $site"
    /** The runner's browser tab, on the web only: Open browser opens it there, and does not answer the card. */
    fun browserTabUrl(server: String, runnerId: String) = "${server.trimEnd('/')}/runners/$runnerId/browser?control=1"

    const val waitingOnYou = "Waiting on you"

    /**
     * Derives a localized display title for system-generated OwnerRequest kinds from `(kind, payload)`
     * (plus [OwnerRequest.browserSite] / [OwnerRequest.repoUrlNorm]) while keeping stored `owner_request.title`
     * canonical English. Falls back to [OwnerRequest.title] for agent-authored kinds or incomplete payloads.
     */
    fun displayTitle(request: OwnerRequest, l10n: OrbitL10n, projectTitle: String? = null): String =
        displayTitle(
            kind = request.kind,
            title = request.title,
            payload = request.payload,
            browserSite = request.browserSite,
            repoUrlNorm = request.repoUrlNorm,
            projectTitle = projectTitle,
            l10n = l10n,
        )

    fun displayTitle(
        kind: String,
        title: String,
        payload: JsonElement? = null,
        browserSite: String? = null,
        repoUrlNorm: String? = null,
        projectTitle: String? = null,
        l10n: OrbitL10n,
    ): String {
        val obj = payload as? JsonObject
        fun nonEmpty(value: String?): String? = value?.trim()?.takeIf { it.isNotEmpty() }
        fun payloadString(key: String): String? =
            nonEmpty((obj?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content)
        fun lastSegment(pathOrRepo: String): String =
            pathOrRepo.split('/').lastOrNull { it.isNotEmpty() } ?: pathOrRepo
        fun extractQuotedTitle(prefix: String, suffix: String): String? =
            if (title.startsWith(prefix) && title.endsWith(suffix) && title.length > prefix.length + suffix.length) {
                nonEmpty(title.substring(prefix.length, title.length - suffix.length))
            } else {
                null
            }

        return when (kind) {
            SETTINGS_CHANGE -> {
                val changes = obj?.get("changes") as? JsonArray
                if (changes != null && changes.isNotEmpty()) {
                    l10n.t(Server.ownerRequestTitleSettingsChange, mapOf("count" to changes.size))
                } else {
                    title
                }
            }
            BROWSER_SIGN_IN -> {
                val site = nonEmpty(browserSite) ?: payloadString("browserSite") ?: payloadString("site")
                if (site != null) l10n.t(Server.ownerRequestTitleBrowserSignIn, mapOf("site" to site)) else title
            }
            WIKI_CREATE -> {
                val repo = nonEmpty(repoUrlNorm) ?: payloadString("repoUrlNorm") ?: payloadString("repository")
                if (repo != null) l10n.t(Server.ownerRequestTitleWikiCreate, mapOf("repository" to lastSegment(repo))) else title
            }
            GIT_IDENTITY -> {
                val runner = payloadString("runnerName")
                val root = payloadString("root")
                if (runner != null && root != null) {
                    l10n.t(Server.ownerRequestTitleGitIdentity, mapOf("runner" to runner, "repository" to lastSegment(root)))
                } else {
                    title
                }
            }
            PROJECT_REOPEN -> {
                val project = nonEmpty(projectTitle)
                    ?: payloadString("projectTitle")
                    ?: extractQuotedTitle("Reopen project “", "”?")
                if (project != null) l10n.t(Server.ownerRequestTitleProjectReopen, mapOf("project" to project)) else title
            }
            LANDING_POLICY_CHANGE -> {
                val project = nonEmpty(projectTitle)
                    ?: payloadString("projectTitle")
                    ?: extractQuotedTitle("Update landing policy for “", "”?")
                if (project != null) l10n.t(Server.ownerRequestTitleLandingPolicyChange, mapOf("project" to project)) else title
            }
            else -> title
        }
    }
    const val holdingUp = "Holding up"
    const val deliveredTo = "Delivered to"
    const val removed = "Removed"
    const val ifNobodyAnswers = "If nobody answers:"
    const val remindLater = "Remind me later"
    const val showNow = "Show now"
    const val keyPlaceholder = "Paste the key"
    const val saveToAccount = "Save to my account secrets for later runs"
    const val saveAsLabel = "Name to save it under"
    const val enterKeyInstead = "Enter a key instead"
    const val useSaved = "Use saved:"
    const val yourAnswer = "Your answer"
    const val notePrompt = "Add a note (optional)"
    const val ownAnswerPrompt = "Or type your own answer…"
    const val declineReason = "Why? The session that asked reads this."
    const val decline = "Decline"
    const val keepIt = "Keep it"
    const val cancel = "Cancel"
    const val revoke = "Revoke"
    const val notRecorded = "That was not recorded"
    const val recommended = "Recommended"
    const val copy = "Copy"
    const val copied = "Copied"
    const val open = "Open"
    const val task = "Task"
    /** The notification's second action: puts the request off for an hour, on this device. */
    const val later = "Later"

    /** The tag beside a card's title. */
    fun kindTag(kind: String) = when (kind) { MANUAL_STEP -> "STEPS"; WIKI_CREATE -> "WIKI"; SETTINGS_CHANGE -> "SETTINGS"; CHANGE -> ChangeCopy.tag; BROWSER_SIGN_IN -> "SIGN IN"; PROJECT_REOPEN -> "REOPEN"; GIT_IDENTITY -> GitIdentityCopy.tag; LANDING_POLICY_CHANGE -> io.orbitd.android.core.landing.LandingPolicyCopy.changeTag; else -> kind }
    /** The card's primary button. */
    fun primary(kind: String) = when (kind) { DECISION -> "Send answer"; SECRET -> "Provide key"; MANUAL_STEP -> "Mark done"; WIKI_CREATE -> "Create wiki"; SETTINGS_CHANGE -> SettingsChangeCopy.save; CHANGE -> ChangeCopy.primary; BROWSER_SIGN_IN -> "Open browser"; PROJECT_REOPEN -> ProjectReopenCopy.reopen; GIT_IDENTITY -> GitIdentityCopy.primary; LANDING_POLICY_CHANGE -> io.orbitd.android.core.landing.LandingPolicyCopy.changePrimary; else -> "Confirm" }
    /** A push's primary action, which opens the card on its input. */
    fun pushAction(kind: String): String? = pushAction(kind, OrbitL10n(UiLanguage.EN))
    fun pushAction(kind: String, l10n: OrbitL10n): String? = when (kind) {
        SECRET -> l10n.t(Notifications.provideKey)
        DECISION -> l10n.t(Notifications.answer)
        MANUAL_STEP -> l10n.t(Notifications.markDone)
        CONFIRM, WIKI_CREATE, SETTINGS_CHANGE, CHANGE, PROJECT_REOPEN, GIT_IDENTITY, LANDING_POLICY_CHANGE -> l10n.t(Notifications.review)
        BROWSER_SIGN_IN -> l10n.t(Notifications.signIn)
        else -> null
    }
    fun declineLabel(kind: String) = if (kind == MANUAL_STEP) "Can’t do this…" else "Decline…"

    /** Orbit's mark on the turn it queues when a request ends (apiserver `ownerRequestResolutionTurn`). */
    const val RESOLUTION_MARK = "This turn was queued by Orbit when the request ended, not typed by a person."
    private val resolutionHead = Regex("""^Orbit owner request (\S+) \([A-Z_]+\) ended (DONE|DECLINED|EXPIRED|WITHDRAWN)[:.] """)
    private val resolutionLabels = mapOf(
        "DONE" to "Owner action resolved", "DECLINED" to "Owner declined the request",
        "EXPIRED" to "Owner request expired", "WITHDRAWN" to "Owner request withdrawn",
    )

    /**
     * The divider drawn for the turn Orbit starts when a request ends, or null for any other turn: nobody typed it, so it is not a
     * bubble in the owner's name. The web's `resolutionTurnLabel` and OrbitKit's `OwnerRequests.resolutionTurnLabel`.
     */
    fun resolutionTurnLabel(text: String?): String? {
        if (text == null || !text.contains(RESOLUTION_MARK)) return null
        val ending = resolutionHead.find(text)?.groupValues?.get(2) ?: return null
        return "${resolutionLabels.getValue(ending)} · turn started automatically"
    }

    /**
     * The request a resolution turn tells its session about, as the server wrote it (its UUID), or null for any other turn. Nobody typed
     * it, so it never waits in the reader's tray: the request's own card says where it stands (docs/mocks/owner-request-ended-turn, A).
     * The web's `resolutionTurnRequestId`.
     */
    fun resolutionTurnRequestId(text: String?): String? {
        if (text == null || !text.contains(RESOLUTION_MARK)) return null
        return resolutionHead.find(text)?.groupValues?.get(1)
    }

    /** The card's line for that turn, under who ended it (web `RESOLUTION_PROGRESS_COPY`). */
    const val progressQueued = "Agent reads it next turn"
    const val progressSendNow = "Send now"
    const val progressSending = "Sending…"
    const val progressSteered = "Sent into this turn"
    const val progressRead = "Agent has it"

    /** Talking about a request rather than answering it, as every card that hands a reply to the composer says it. */
    const val chatAction = "Chat about this"
    /**
     * What a press of [chatAction] puts in front of the owner's words, in the composer of the session that asked: which request, and
     * that it is still open. Nothing is resolved. The web's `ownerRequestChatContext` and OrbitKit's `OwnerRequests.chatContext`.
     */
    fun chatContext(request: OwnerRequest) = "The owner pressed Chat about this on your request “${request.title}” " +
        "(owner request ${request.id}). It is still open: not marked done and not declined. Their message:"

    /** A pending request whose deadline has passed. The door refuses it; the sweep writes EXPIRED within a minute. */
    fun pastDeadline(request: OwnerRequest, now: Instant): Boolean = parse(request.expiresAt)?.let { !it.isAfter(now) } == true

    /** The questions a Complete would end (web `questionsCompleteEnds`): every PENDING one [sessionId] asked and not past its deadline,
     * but a schedule's or a condition's card, which the server leaves to its own flow. */
    fun questionsCompleteEnds(requests: List<OwnerRequest>, sessionId: String, now: Instant): List<OwnerRequest> =
        requests.filter { it.askedBySessionId.isNotEmpty() && key(it.askedBySessionId) == key(sessionId) && it.state == PENDING &&
            !pastDeadline(it, now) && !it.kind.startsWith("SCHEDULE_") && !it.kind.startsWith("CONDITION_") }

    /** The confirmation Complete asks for when the session still has questions waiting on the owner (web `COMPLETE_WITH_QUESTIONS_COPY`). */
    fun completeWithQuestionsTitle(count: Int) =
        if (count == 1) "This session has a question waiting on you" else "This session has $count questions waiting on you"
    fun completeWithQuestionsDescription(count: Int) =
        if (count == 1) "Completing it withdraws the question unanswered, and the session goes ahead as if nobody answered."
        else "Completing it withdraws them unanswered, and the session goes ahead as if nobody answered."
    const val completeAndWithdraw = "Complete and withdraw"
    const val keepItOpen = "Keep it open"

    /** "2m ago", as the web's `ago` writes it. */
    fun ago(iso: String?, now: Instant): String {
        val at = parse(iso) ?: return "unknown"
        val diff = Duration.between(at, now)
        return if (diff.seconds < 10) "just now" else "${BackgroundWakeCard.duration(diff.seconds)} ago"
    }

    /** The header's right half: "Asked 2m ago · expires in 3d". */
    fun askedLine(request: OwnerRequest, now: Instant): String {
        val expiry = parse(request.expiresAt)?.let { at ->
            val left = Duration.between(now, at)
            if (left.isZero || left.isNegative) "expired" else "expires in ${BackgroundWakeCard.duration(left.seconds)}"
        }
        return "Asked ${ago(request.createdAt, now)}" + (expiry?.let { " · $it" } ?: "")
    }

    /** Where the key goes and what it can do there, in the wording of the secrets design (§7.3). */
    fun secretNotice(spec: OwnerRequestSecretSpec, runner: String): String {
        val where = if (spec.filePath != null)
            "Goes straight to $runner as a file. Orbit keeps it out of this conversation, but any program running as the runner’s user on $runner can read the file until it is removed."
        else "Goes straight to $runner. Orbit keeps it out of this conversation and away from the agent; only commands the agent runs with it can use it."
        return "$where Use a key you can revoke."
    }

    fun destination(spec: OwnerRequestSecretSpec, runner: String) =
        "Runner $runner ${if (spec.filePath != null) "at" else "as"} ${spec.filePath ?: spec.envVar.orEmpty()}"

    fun removedFact(request: OwnerRequest) =
        if (request.secretScope == "SESSION") "When the session ends, or after 7 days" else "When the task ends, or after 7 days"

    // A request asking for several keys (docs/mocks/owner-request-multi-secret).

    /** The keys of a SECRET request asking for several; null for a single-key one, which keeps its own card. */
    fun multiSecretKeys(request: OwnerRequest): List<OwnerRequestSecretKey>? =
        request.secretSpecs?.takeIf { request.kind == SECRET && it.size > 1 }

    fun provideKeys(count: Int) = "Provide $count keys"

    /** Where every key goes, "as" once for a run of env vars: "as A and B", "as A, at ~/k and as C". */
    private fun keysTargets(keys: List<OwnerRequestSecretKey>, separator: (Int) -> String) = buildString {
        keys.forEachIndexed { index, key ->
            if (index > 0) append(separator(index))
            append(when {
                key.filePath != null -> "at ${key.filePath}"
                index > 0 && keys[index - 1].filePath == null -> key.envVar ?: key.name
                else -> "as ${key.envVar ?: key.name}"
            })
        }
    }

    /** The Delivered to fact: "Runner HPC as R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY". */
    fun keysDestination(keys: List<OwnerRequestSecretKey>, runner: String) = "Runner $runner ${keysTargets(keys) { ", " }}"

    /** The outcome line: "Delivered to HPC as R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY". */
    fun keysDelivered(keys: List<OwnerRequestSecretKey>, runner: String) =
        "Delivered to $runner ${keysTargets(keys) { if (it == keys.size - 1) " and " else ", " }}"

    /** The one notice under a multi-key card's keys. */
    fun secretKeysNotice(keys: List<OwnerRequestSecretKey>, runner: String): String {
        val where = if (keys.any { it.filePath != null })
            "Goes straight to $runner. Orbit keeps these keys out of this conversation, but any program running as the runner’s user on $runner can read a key written to a file until it is removed."
        else "Goes straight to $runner. Orbit keeps these keys out of this conversation and away from the agent; only commands the agent runs with them can use them."
        return "$where Use keys you can revoke."
    }

    fun keysOnItsWay(count: Int, runner: String) = "$count keys are on their way to $runner."
    fun offlineKeys(runner: String, until: String?) = "$runner is offline. Orbit will deliver these when it comes back${until?.let { ", until $it" } ?: ""}."
    fun enterKeysAgain(runner: String) = "You can enter the keys again once $runner confirms the earlier ones are gone."
    /** "R2_SECRET_ACCESS_KEY did not reach HPC, so neither key was delivered". */
    fun keysDidNotReach(failedKey: String?, runner: String, count: Int) =
        "${failedKey ?: "A key"} did not reach $runner, so ${if (count == 2) "neither key was" else "none of the keys were"} delivered"
    /** The server's note on a key not delivered only because another key of its request failed. */
    private const val SIBLING_NOT_DELIVERED = "Not delivered: another key of this request did not reach the runner."
    /** The line under that: the failed key's own reason, then what to do. */
    fun keysFailedDetail(grant: OwnerRequestSecretGrant, count: Int): String =
        failureNote(grant) + "Enter ${if (count == 2) "both" else "them all"} again."
    /** The same line while the runner still drops the key it did receive (REMOVING): the keys go in again once it confirms. */
    fun keysFailedWhileRemoving(grant: OwnerRequestSecretGrant, runner: String, count: Int): String =
        failureNote(grant) + "You can enter ${if (count == 2) "both" else "them all"} again once $runner confirms the one it received is gone."
    /** The runner's reason and a space, when it gave one (a sibling's own note says only that another key failed). */
    private fun failureNote(grant: OwnerRequestSecretGrant): String =
        grant.removalNote?.trim()?.takeIf { it.isNotEmpty() && it != SIBLING_NOT_DELIVERED }?.let { "$it " } ?: ""

    /** One key's draft on a multi-key card: held in the card's state only, like the single key's. */
    data class SecretKeyDraft(val saveAs: String, val value: String = "", val save: Boolean = false, val savedId: String? = null) {
        val ready get() = savedId != null || (value.isNotBlank() && (!save || saveAs.isNotBlank()))
    }

    /** Whether a multi-key Provide can be pressed: every key filled, typed or saved. */
    fun keysReady(drafts: List<SecretKeyDraft>, count: Int) = drafts.size == count && drafts.all { it.ready }

    fun onItsWay(runner: String) = "Key is on its way to $runner."
    fun offline(runner: String, until: String?) = "$runner is offline. Orbit will deliver this when it comes back${until?.let { ", until $it" } ?: ""}."
    fun enterAgain(runner: String) = "You can enter a key again once $runner confirms the earlier one is gone."
    fun didNotReach(runner: String) = "The key did not reach $runner"
    fun usingSaved(label: String?) = "Using saved “${label ?: "secret"}”"
    fun verifyHint(hint: String) = "How to check: $hint"
    fun reminder(time: String?) = "Reminder ${time.orEmpty()}".trim()

    /** Whether the primary button can be pressed with what has been put in. */
    fun ready(request: OwnerRequest, value: String, save: Boolean, saveAs: String, savedId: String?, option: Int?, text: String,
        gitName: String = "", gitEmail: String = "") = when (request.kind) {
        GIT_IDENTITY -> GitIdentityCopy.valueError("name", gitName) == null && GitIdentityCopy.valueError("email", gitEmail) == null
        SECRET -> savedId != null || (value.isNotBlank() && (!save || saveAs.isNotBlank()))
        DECISION -> option != null || text.isNotBlank()
        else -> true
    }

    /** The summary's second line: what came of it. */
    fun outcomeLine(request: OwnerRequest, runner: String): String {
        if (request.kind == PROJECT_REOPEN) return ProjectReopenCopy.outcomeLine(request)
        val note = request.resolutionNote?.trim()?.takeIf { it.isNotEmpty() }
        return when (request.state) {
            "DECLINED" -> if (request.kind == BROWSER_SIGN_IN) notNow else note?.let { "Declined: “$it”" } ?: "Declined"
            "EXPIRED" -> "Expired before anyone answered"
            "WITHDRAWN" -> note?.let { "Withdrawn: “$it”" } ?: "Withdrawn"
            else -> when {
                multiSecretKeys(request) != null -> keysDelivered(multiSecretKeys(request)!!, runner)
                request.kind == SECRET && request.secretSpec != null -> request.secretSpec.let {
                    "Delivered to $runner ${if (it.filePath != null) "at" else "as"} ${it.filePath ?: it.envVar.orEmpty()}"
                }
                request.kind == DECISION -> {
                    val label = request.answer?.option?.let { request.options?.getOrNull(it)?.label }
                    val said = request.answer?.text?.trim()?.takeIf { it.isNotEmpty() }
                    when {
                        label != null -> said?.let { "$label: “$it”" } ?: label
                        said != null -> "“$said”"
                        else -> "Answered"
                    }
                }
                request.kind == CONFIRM -> "Confirmed"
                request.kind == SETTINGS_CHANGE -> SettingsChangeCopy.changed(SettingsFromConversation.entries(request.payload).size)
                request.kind == CHANGE && request.changeSpec != null -> request.changeSpec.let {
                    ChangeCopy.applied(runner, request.answer?.actualBefore ?: it.before, request.answer?.applied ?: it.requested, it.requested)
                }
                request.kind == WIKI_CREATE -> request.answer?.name?.takeIf { it.isNotEmpty() }?.let { "Created the wiki $it" } ?: "Wiki created"
                request.kind == BROWSER_SIGN_IN -> signedIn(request.browserSite.orEmpty())
                request.kind == GIT_IDENTITY -> request.answer?.let { answer ->
                    val name = answer.name?.takeIf { it.isNotEmpty() }
                    val email = answer.email?.takeIf { it.isNotEmpty() }
                    if (name != null && email != null) GitIdentityCopy.saved(name, email) else null
                } ?: "Saved"
                request.kind == LANDING_POLICY_CHANGE -> io.orbitd.android.core.landing.LandingPolicyCopy.changeAppliedOutcome
                else -> "Marked done"
            }
        }
    }

    fun endedBy(request: OwnerRequest): String? = when {
        request.state == "EXPIRED" -> null
        request.resolvedByUserId != null -> "by you"
        else -> "by the session that asked"
    }

    /** "by you · 16:00 · via Android" — who, when and from which device. */
    fun byLine(request: OwnerRequest, now: Instant, zone: ZoneId = ZoneId.systemDefault()): String =
        listOfNotNull(endedBy(request), request.resolvedAt?.let { OwnerReview.receiptTime(it, now, zone) },
            device(request.resolvedClient)?.let { "via $it" }).joinToString(" · ")

    fun device(client: String?): String? = when (client) { "web" -> "Web"; "ios" -> "iPhone"; "macos" -> "Mac"; "android" -> "Android"; else -> null }

    private val grantEndings = mapOf(
        "TASK_ENDED" to "Removed when the task ended",
        "SESSION_ENDED" to "Removed when the session ended",
        "EXPIRED" to "Removed when it expired",
        "WITHDRAWN" to "Removed: the agent released it",
        "REVOKED" to "Removed: you revoked it",
        "MOVED" to "Removed when the session moved to another runner",
        "RUNNER_DELETED" to "The runner was deleted; removal unconfirmed",
        "KEY_UNREADABLE" to "Removed: the stored key could not be read",
        "DELIVERY_FAILED" to "Delivery failed",
    )

    /** A removal the card must state on any request, not only a DONE one (design §6.1, §6.3, §6.4). */
    fun removalToTell(grant: OwnerRequestSecretGrant?): Boolean {
        if (grant == null) return false
        if (grant.state == "REMOVING") return true
        if (grant.state != "REMOVED" || grant.endReason == "DELIVERY_FAILED") return false
        return grant.endReason == "RUNNER_DELETED" || !grant.removalNote.isNullOrBlank()
    }

    /** Where a delivered key stands now (design §6): in, being removed, or gone and why. */
    fun grantLine(grant: OwnerRequestSecretGrant, runner: String, now: Instant, zone: ZoneId = ZoneId.systemDefault()): String? {
        fun at(iso: String?) = iso?.let { OwnerReview.receiptTime(it, now, zone) }.orEmpty()
        return when (grant.state) {
            "ACTIVE" -> "${if ((grant.keyCount ?: 1) > 1) "Keys are" else "Key is"} in · expires ${at(grant.expiresAt)}"
            "REMOVING" -> if (!grant.runnerOnline && grant.runnerLastSeenAt != null)
                "Removal pending: $runner has not been online since ${at(grant.runnerLastSeenAt)}"
                else "Removal pending: waiting for $runner to confirm"
            "REMOVED" -> {
                val note = grant.removalNote
                if (note != null && note.startsWith("Removal unconfirmed")) note
                else {
                    val why = grant.endReason?.let(grantEndings::get) ?: "Removed"
                    if (!note.isNullOrEmpty()) "$why. $note" else why
                }
            }
            else -> null
        }
    }

    /** The grant line a resolved request shows: a DONE one's whole story, any other's only a removal it must tell. */
    fun resolvedGrant(request: OwnerRequest): OwnerRequestSecretGrant? =
        request.secretGrant?.takeIf { request.kind == SECRET && (request.state == "DONE" || removalToTell(it)) }

    data class SnoozeChoice(val label: String, val duration: Duration)
    val snoozeChoices = listOf(SnoozeChoice("In 1 hour", Duration.ofHours(1)), SnoozeChoice("In 4 hours", Duration.ofHours(4)),
        SnoozeChoice("Tomorrow", Duration.ofDays(1)))
    /** The push's Later: an hour. */
    val laterDuration: Duration = Duration.ofHours(1)

    /** The choices that come back before the deadline: a reminder after it would remind nobody. */
    fun snoozeChoices(request: OwnerRequest, now: Instant): List<SnoozeChoice> {
        val deadline = parse(request.expiresAt) ?: return snoozeChoices
        return snoozeChoices.filter { now.plus(it.duration).isBefore(deadline) }
    }

    /** The one spelling a request is kept under on this device (a push names the UUID, a read may name the short id). */
    fun key(id: String): String = canonicalId(id) ?: id

    /** This session's requests, oldest first, each once: pending ones come from their own read as well. */
    fun forSession(sessionId: String, vararg lists: List<OwnerRequest>): List<OwnerRequest> {
        val byId = LinkedHashMap<String, OwnerRequest>()
        lists.forEach { list -> list.filter { same(it.askedBySessionId, sessionId) }.forEach { byId[key(it.id)] = it } }
        return byId.values.sortedBy { parse(it.createdAt) ?: Instant.MIN }
    }

    /** The request a press on a session's needs-you notice opens: the oldest it asked that is still pending, or null when this
     * device holds none of them yet (OrbitKit `oldestPending`). */
    fun oldestPending(sessionId: String, vararg lists: List<OwnerRequest>): OwnerRequest? =
        forSession(sessionId, *lists).firstOrNull { it.pending }

    /**
     * Where each request goes in a conversation (web `decisionReceiptAnchor`): after the last row stamped at or before it was filed,
     * by the row's index, or -1 ahead of every row. Requests with no readable moment are left out.
     */
    fun place(rowTimes: List<String?>, requests: List<OwnerRequest>): Map<Int, List<OwnerRequest>> {
        val times = rowTimes.map(::parse)
        return requests.mapNotNull { request ->
            val at = parse(request.createdAt) ?: return@mapNotNull null
            times.indexOfLast { it != null && !it.isAfter(at) } to request
        }.groupBy({ it.first }, { it.second })
    }

    /** The CHANGE card's note under the number: what [n] would do to a runner now at [current], or null when it changes nothing. */
    fun changeEffect(n: Int, current: Int): String? = when { n < current -> ChangeCopy.lowering(n); n > current -> ChangeCopy.raising(n); else -> null }

    /** A link the card may open: only a web page, because the address is an agent's words. */
    fun openableLink(link: String): String? = runCatching { java.net.URI(link) }.getOrNull()
        ?.takeIf { it.scheme?.lowercase() in setOf("http", "https") }?.let { link }

    internal fun parse(iso: String?): Instant? = iso?.let { runCatching { Instant.parse(it) }.getOrNull() }

    private fun same(a: String?, b: String?) = a == b || (a != null && b != null && canonicalId(a) != null && canonicalId(a) == canonicalId(b))

    /** The UUID a public id spells (OrbitKit `PublicID`), lowercase. */
    private fun canonicalId(value: String): String? {
        if (value.matches(Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"))) return value.lowercase()
        val alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
        if (value.isEmpty() || value.length > 22 || value.any { it !in alphabet }) return null
        var number = java.math.BigInteger.ZERO
        value.forEach { number = number * java.math.BigInteger.valueOf(62) + java.math.BigInteger.valueOf(alphabet.indexOf(it).toLong()) }
        if (number.bitLength() > 128) return null
        val hex = number.toString(16).padStart(32, '0')
        return "${hex.take(8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}"
    }
}

/**
 * The owner's doors on owner requests. A secret's value goes in one request body built here and is never kept: not in a cache, a
 * log, a saved state or an error (the transport redacts both request and response).
 */
class OwnerRequestsApi(private val api: OrbitApi, private val handle: SessionHandle) {
    suspend fun list(state: String): List<OwnerRequest> = listWithSchedules(state).first

    /** The list, and apart from it the scheduled tasks' four kinds (SCHEDULE_FAILED, _HELD, _APPROVAL, _WIDEN), which no session
     * files and [OwnerRequest] does not draw: they are answered at the schedule's own doors (docs/scheduled-tasks-design.md §6.4). */
    suspend fun listWithSchedules(state: String): Pair<List<OwnerRequest>, List<io.orbitd.android.core.schedule.ScheduleWaitingItem>> =
        listWithConditions(state).let { it.first to it.second }

    /** A condition's two kinds off the same list (CONDITION_UNKNOWN, CONDITION_STILL_WAITING): written by the condition, drawn by
     * its own card, answered at its own doors (docs/condition-triggers-design.md §5.3, §6.2). */
    suspend fun listWithConditions(state: String): Triple<List<OwnerRequest>, List<io.orbitd.android.core.schedule.ScheduleWaitingItem>,
        List<io.orbitd.android.core.schedule.ConditionWaitingItem>> {
        val body = api.request(handle, ApiRequest(listOf("owner-requests"), query = listOf("state" to state))).requireSuccess().body
        val requests = Wire.decode(body, OwnerRequestList.serializer()).requests
        val list = Wire.decode(body, JsonObject.serializer())
        val rows = (list["requests"] as? JsonArray).orEmpty()
        return Triple(requests.filterNot { it.kind in io.orbitd.android.core.schedule.ScheduleWaitingItem.KINDS ||
            it.kind in io.orbitd.android.core.schedule.ConditionWaitingItem.KINDS },
            rows.mapNotNull { io.orbitd.android.core.schedule.ScheduleWaitingItem.parse(it) },
            io.orbitd.android.core.schedule.ConditionWaitingItem.fromRequestList(list))
    }

    suspend fun get(id: String): OwnerRequest =
        Wire.decode(api.request(handle, ApiRequest(listOf("owner-requests", id))).requireSuccess().body, OwnerRequest.serializer())

    /** [sendAsWritten]: the owner's words again, untranslated, after the door refused them 422 TRANSLATION_FAILED (Settings › Translation). */
    suspend fun done(id: String, option: Int? = null, text: String? = null, sendAsWritten: Boolean = false): OwnerRequest = post(id, listOf("done"), buildJsonObject {
        option?.let { put("option", it) }; text?.let { put("text", it) }; if (sendAsWritten) put("sendAsWritten", true)
    })

    suspend fun decline(id: String, reason: String, sendAsWritten: Boolean = false): OwnerRequest = post(id, listOf("decline"), buildJsonObject {
        put("reason", reason); if (sendAsWritten) put("sendAsWritten", true)
    })

    /** WIKI_CREATE's Create wiki: the owner's door that makes the wiki with the card's settings and settles the card (design §3.6). */
    suspend fun createWiki(id: String): OwnerRequest = post(id, listOf("create-wiki"), buildJsonObject { })

    /** SETTINGS_CHANGE's Save changes (design §5.2): writes the proposed values and settles the card DONE. A value that moved since is
     * refused 409 SETTINGS_STALE and nothing is written. */
    suspend fun applySettings(id: String): OwnerRequest = post(id, listOf("apply-settings"), buildJsonObject { })

    /** PROJECT_REOPEN's Reopen (docs/project-reopen-request-design.md §4.2): reopens the project as the project page's press does and
     * settles every pending reopen request of it DONE. Answers with this card. */
    suspend fun reopenProject(id: String): OwnerRequest = post(id, listOf("reopen-project"), null)

    /** LANDING_POLICY_CHANGE's Confirm (docs/design/agent-first-landing.md §9.3, §10.3): applies the coordinator's proposed
     * landing policy edit, bumps policyRevision, and settles the card DONE. */
    suspend fun applyLandingPolicy(id: String): OwnerRequest = post(id, listOf("apply-landing-policy"), null)

    /** CHANGE's Apply (design §3): writes the runner's Max Concurrent with [maxConcurrent] and settles the card DONE. */
    suspend fun applyChange(id: String, maxConcurrent: Int): OwnerRequest =
        post(id, listOf("apply"), buildJsonObject { put("maxConcurrent", maxConcurrent) })

    /** GIT_IDENTITY's Save and continue: the server saves the name and email to the repository's .git/config on its runner, resumes
     * the paused writes and settles the card DONE. 400 for a blank or multi-line value, with nothing sent. The server waits up to a
     * minute for the runner, so this waits longer than that. */
    suspend fun answerGitIdentity(id: String, name: String, email: String): OwnerRequest =
        post(id, listOf("git-identity"), buildJsonObject { put("name", name.trim()); put("email", email.trim()) }, timeoutSeconds = 75)

    /** The key itself, optionally saved under [saveAs]. */
    suspend fun provide(id: String, value: String, saveAs: String? = null): OwnerRequest =
        post(id, listOf("secret"), buildJsonObject { put("value", value); saveAs?.let { put("saveAs", it) } })

    /** Every key of a request asking for several at once, by the names the agent filed them under: each typed (optionally saved
     * under a label) or a saved secret's id. */
    suspend fun provideKeys(id: String, keys: List<Pair<String, OwnerRequests.SecretKeyDraft>>): OwnerRequest =
        post(id, listOf("secret"), buildJsonObject {
            putJsonArray("keys") {
                keys.forEach { (name, draft) ->
                    addJsonObject {
                        put("name", name)
                        if (draft.savedId != null) put("savedSecretId", draft.savedId)
                        else { put("value", draft.value); if (draft.save) put("saveAs", draft.saveAs.trim()) }
                    }
                }
            }
        })

    /** A saved secret instead of a typed key. */
    suspend fun provideSaved(id: String, savedSecretId: String): OwnerRequest =
        post(id, listOf("secret"), buildJsonObject { put("savedSecretId", savedSecretId) })

    suspend fun cancelSecret(id: String): OwnerRequest = post(id, listOf("secret", "cancel"), null)
    suspend fun revokeSecret(id: String): OwnerRequest = post(id, listOf("secret", "revoke"), null)

    suspend fun accountSecrets(): List<AccountSecret> =
        Wire.decode(api.request(handle, ApiRequest(listOf("account-secrets"))).requireSuccess().body, AccountSecretList.serializer()).secrets

    private suspend fun post(id: String, door: List<String>, body: JsonObject?, timeoutSeconds: Long? = null): OwnerRequest {
        val bytes = body?.toString()?.encodeToByteArray()
        try {
            val response = api.request(handle, ApiRequest(listOf("owner-requests", id) + door, HttpMethod.POST, body = bytes,
                readTimeoutSeconds = timeoutSeconds, callTimeoutSeconds = timeoutSeconds)).requireSuccess()
            return Wire.decode(response.body, OwnerRequest.serializer())
        } finally { bytes?.fill(0) }
    }
}

/** The CHANGE card's words (web `CHANGE_COPY`, lib/ownerRequests.ts); a test holds them equal. */
object ChangeCopy {
    const val tag = "SETTING"
    const val primary = "Apply"
    const val numberLabel = "Max Concurrent"
    fun setting(runner: String) = "$runner · Max Concurrent"
    fun runningNow(n: Int) = "$n running now"
    fun wasWhenAsked(before: Int) = "Was $before when asked."
    fun lowering(n: Int) = "Nothing running stops. New sessions wait until fewer than $n run."
    fun raising(n: Int) = "Up to $n sessions can run at once on this machine."
    fun applied(runner: String, from: Int, to: Int, requested: Int) =
        "Applied: $runner Max Concurrent $from → $to${if (to != requested) " (asked for $requested)" else ""}"
}

/** The GIT_IDENTITY card's words and value rules (web `GIT_IDENTITY_COPY` and `gitIdentityValueError`, @orbit/shared). The title and
 * why are the server's own. */
object GitIdentityCopy {
    const val tag = "GIT"
    const val primary = "Save and continue"
    const val nameLabel = "Name"
    const val emailLabel = "Email"
    /** The longest name or email an answer may carry (`MAX_GIT_IDENTITY_VALUE`). */
    const val maxValue = 256
    /** Under the form: where the answer goes. */
    fun whereSaved(runner: String, root: String) = "Saved to $root/.git/config on $runner. Your global git config is not changed."
    fun pausedCount(n: Int) = "$n paused write${if (n == 1) "" else "s"} will run again."
    fun saved(name: String, email: String) = "Saved $name <$email>; the paused work is running again."

    /** Why a name or email cannot be saved, as the server says it, or null when it can. [what] is "name" or "email". */
    fun valueError(what: String, value: String): String? = when {
        value.isBlank() -> "The git $what is blank. Enter one."
        value.any { it == '\r' || it == '\n' || it == '\u0000' } -> "The git $what must be one line."
        value.trim().length > maxValue -> "The git $what is longer than $maxValue characters."
        else -> null
    }
}

/** What a GIT_IDENTITY request's payload holds that the card draws (`GitIdentityPayload`). It carries no name or email git already
 * has, so the fields start empty. */
data class GitIdentityRequest(val runnerName: String, val root: String, val pausedCount: Int) {
    val whereSaved get() = GitIdentityCopy.whereSaved(runnerName, root)
    val pausedLine get() = if (pausedCount > 0) GitIdentityCopy.pausedCount(pausedCount) else null

    companion object {
        /** Null for a request that is not a GIT_IDENTITY or whose payload names no repository. */
        fun of(request: OwnerRequest): GitIdentityRequest? {
            if (request.kind != OwnerRequests.GIT_IDENTITY) return null
            val payload = request.payload as? JsonObject ?: return null
            fun string(key: String) = (payload[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
            return GitIdentityRequest(string("runnerName") ?: return null, string("root") ?: return null,
                (payload["paused"] as? JsonArray)?.size ?: 0)
        }
    }
}
