package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions

/**
 * What every client says for each failure class: the card in the conversation, the mark in the session list, and the
 * phone alert (the session failure reasons plan, §4.2; the board the owner approved on 2026-12-18,
 * docs/mocks/session-failure-cards, with its two fixes). This is `@orbit/shared`'s sessionFailureCopy.ts word for word;
 * sessionFailureCopy.golden.json holds the same table as data, and SessionFailureCopyParityTest holds this file to it.
 * Change a word here, in the golden file and in every other implementation together.
 */
object SessionFailureCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    /** The failure classes (shared sessionFailureReason.ts SESSION_FAILURE_CLASSES), in their order there. */
    val CLASSES = listOf("HARNESS", "PROVIDER_LIMIT", "PROVIDER_UNAVAILABLE", "AUTH", "SETUP", "REQUEST", "TASK_CHECK", "POLICY_GATE")

    /** The card's and mark's colour: red x, amber hand, grey clock. */
    enum class Tone { RED, AMBER, GREY }

    /** The glyph a mark draws: the x of Failed, the hand of Needs you, or a clock for a failure that is only a wait. */
    enum class MarkIcon { X, HAND, CLOCK }

    /** A failure class's mark (shared SESSION_FAILURE_MARKS). */
    enum class Mark(val word: String, val tone: Tone, val icon: MarkIcon, private val key: String) {
        ORBIT_ERROR("Orbit error", Tone.RED, MarkIcon.X, Sessions.failureMarkOrbitError),
        LIMIT_REACHED("Limit reached", Tone.GREY, MarkIcon.CLOCK, Sessions.failureMarkLimitReached),
        PROVIDER_UNAVAILABLE("Provider unavailable", Tone.GREY, MarkIcon.CLOCK, Sessions.failureMarkProviderUnavailable),
        SIGN_IN_NEEDED("Sign-in needed", Tone.AMBER, MarkIcon.HAND, Sessions.failureMarkSignInNeeded),
        ACCOUNT_NEEDS_ACTION("Account needs action", Tone.AMBER, MarkIcon.HAND, Sessions.failureMarkAccountNeedsAction),
        SETUP_NEEDED("Setup needed", Tone.AMBER, MarkIcon.HAND, Sessions.failureMarkSetupNeeded),
        MESSAGE_REFUSED("Message refused", Tone.AMBER, MarkIcon.HAND, Sessions.failureMarkMessageRefused),
        CHECK_FAILED("Check failed", Tone.RED, MarkIcon.X, Sessions.failureMarkCheckFailed),
        WAITING_FOR_PREREQUISITE("Waiting for prerequisite", Tone.GREY, MarkIcon.CLOCK, Sessions.failureMarkWaitingForPrerequisite);

        fun label(l10n: OrbitL10n = en): String = l10n.t(key)
    }

    /** The mark of each class (shared CLASS_MARKS). */
    val CLASS_MARKS: Map<String, Mark> = mapOf(
        "HARNESS" to Mark.ORBIT_ERROR,
        "PROVIDER_LIMIT" to Mark.LIMIT_REACHED,
        "PROVIDER_UNAVAILABLE" to Mark.PROVIDER_UNAVAILABLE,
        "AUTH" to Mark.SIGN_IN_NEEDED,
        "SETUP" to Mark.SETUP_NEEDED,
        "REQUEST" to Mark.MESSAGE_REFUSED,
        "TASK_CHECK" to Mark.CHECK_FAILED,
        "POLICY_GATE" to Mark.WAITING_FOR_PREREQUISITE,
    )

    /** The class as one this build knows, else null: a class a newer server added draws the generic card and mark. */
    fun knownClass(value: String?): String? = value?.takeIf { CLASS_MARKS.containsKey(it) }

    /** The mark of a failure's class, or null when the plain red Failed stays: no class, an unknown one, an older server. */
    fun markOf(cls: String?, code: String? = null): Mark? =
        // Signed in, but the account itself needs something (a top-up, a payment method): signing in again fixes nothing.
        if (cls == "AUTH" && code == "ACCOUNT_ACTION_REQUIRED") Mark.ACCOUNT_NEEDS_ACTION else knownClass(cls)?.let(CLASS_MARKS::get)

    /** A card action, by the label the golden table gives it (shared SESSION_FAILURE_ACTION_LABELS). `{model}` is the
     * composer's next model. */
    enum class Action(val label: String, private val key: String) {
        TRY_NOW("Try now", Sessions.failureActionTryNow),
        TURN_OFF_AUTO_RETRY("Turn off auto-retry", Sessions.failureActionTurnOffAutoRetry),
        TRY_AGAIN("Try again", Sessions.failureActionTryAgain),
        CONTINUE("Continue", Sessions.failureActionContinue),
        CHAT_ABOUT_THIS("Chat about this", Sessions.failureActionChatAboutThis),
        /** A switch, not a button. */
        AUTO_RETRY("Auto-retry", Sessions.failureActionAutoRetry),
        SWITCH_ACCOUNT_OR_MODEL("Switch account or model", Sessions.failureActionSwitchAccountOrModel),
        RETRY_ON_MODEL("Retry on {model}", Sessions.failureActionRetryOnModel),
        OPEN_MACHINES_AND_MODELS("Open Machines & models", Sessions.failureActionOpenMachinesAndModels),
        /** The key's own page, which shows its account's balance. */
        VIEW_KEY_AND_BALANCE("View key and balance", Sessions.failureActionViewKeyAndBalance),
        OPEN_THE_RUNNER("Open the runner", Sessions.failureActionOpenTheRunner),
        START_IT_AGAIN("Start it again", Sessions.failureActionStartItAgain),
        EDIT_MESSAGE("Edit message", Sessions.failureActionEditMessage),
        SHOW_DETAILS("Show details", Sessions.failureActionShowDetails),
        VIEW_CHECK_OUTPUT("View check output", Sessions.failureActionViewCheckOutput),
        OPEN_THE_PREREQUISITE("Open the prerequisite", Sessions.failureActionOpenThePrerequisite);

        fun localizedLabel(l10n: OrbitL10n = en, model: String? = null): String =
            if (this == RETRY_ON_MODEL) l10n.t(key, mapOf("model" to (model ?: "{model}"))) else l10n.t(key)
    }

    /** The rows under Show details, on every card (shared SESSION_FAILURE_DETAILS). */
    object Details {
        const val summary = "Show details"
        const val code = "Code:"
        const val sessionId = "Session id:"
        const val copy = "Copy"

        fun summary(l10n: OrbitL10n = en): String = l10n.t(Sessions.failureActionShowDetails)
        fun hide(l10n: OrbitL10n = en): String = l10n.t(Sessions.failureActionHideDetails)
        fun code(l10n: OrbitL10n = en): String = l10n.t(Sessions.failureDetailsCode)
        fun sessionId(l10n: OrbitL10n = en): String = l10n.t(Sessions.failureDetailsSessionId)
        fun copy(l10n: OrbitL10n = en): String = l10n.t(Sessions.failureDetailsCopy)
    }

    /** The server's `failureReason`, as the card reads it; null from an older server. */
    data class Reason(val cls: String?, val code: String?, val said: String?)

    /** The facts beside the reason that the card's sentences name. Anything absent drops its clause, never guesses it. */
    data class Input(
        val reason: Reason?,
        /** The stored error, whole. */
        val error: String? = null,
        /** The provider's name as the card names it ([providerName]). */
        val provider: String? = null,
        /** The engine's product name. */
        val engine: String? = null,
        val machine: String? = null,
        /** The account whose limit it is. */
        val account: String? = null,
        /** An armed retry: `in 28 sec`, or `now` once it is due. */
        val retrying: String? = null,
        /** HARNESS: whether anything had run before it broke. */
        val workRan: Boolean = false,
        /** PROVIDER_LIMIT: which limit and when it resets (`at 6:20 PM`). */
        val limit: String? = null,
        val resets: String? = null,
        /** AUTH: it runs on a configured key, which is fixed in the provider's account rather than by signing in. */
        val apiKey: Boolean = false,
        /** AUTH: that key's page shows its account's balance (a DeepSeek key of the reader's own). */
        val keyBalance: Boolean = false,
        /** POLICY_GATE: the line the run starts from. */
        val branch: String? = null,
    )

    /** What the card draws (shared SessionFailureCard). [actions]' first is the filled press, unless a retry is armed. */
    data class Card(
        val title: String,
        val body: String,
        val tone: Tone,
        val actions: List<Action>,
        /** Under the Auto-retry switch while a retry is armed. */
        val autoRetryNote: String? = null,
    )

    /** A built-in provider's name as the card says it (shared PROVIDER_NAMES). */
    private val PROVIDER_NAMES = mapOf(
        "claude" to "Claude", "codex" to "Codex", "kimi" to "Kimi", "antigravity" to "Antigravity",
        "opencode" to "OpenCode", "dsh" to "DeepSeek", "cursor" to "Cursor", "grok" to "Grok", "pi" to "Pi",
    )

    /** Who answers the session, as the card names it: the built-in provider's name, or a configured one's own label. */
    fun providerName(provider: String?, label: String? = null, l10n: OrbitL10n = en): String =
        PROVIDER_NAMES[provider] ?: (label?.takeIf { it.isNotEmpty() } ?: l10n.t(Sessions.failureDefaultProvider))

    /** A refused start's one-line diagnosis key, per fixAction (shared SOURCE_FIX_ACTION_WHY_KEYS). */
    private val FIX_ACTION_WHY_KEYS = mapOf(
        "BIND_CODEBASE" to Projects.projectRefusedBindCodebase,
        "FIX_WORKSPACE_REPO" to Projects.projectRefusedWorkspaceRepo,
        "RETRY_OR_FIX_CREDENTIALS" to Projects.projectRefusedCredentials,
        "CLONE_WORKSPACE_REPO" to Projects.projectRefusedNoCheckout,
        "FIX_WORKSPACE_REMOTE" to Projects.projectRefusedRemote,
        "FIX_REF" to Projects.projectRefusedRef,
        "RESTORE_COMMIT" to Projects.projectRefusedCommit,
        "SYNC_INTEGRATION_LINE" to Projects.projectRefusedSync,
        "ENABLE_ISOLATION" to Projects.projectRefusedIsolation,
        "FIX_RUNNER_CHECKOUT" to Projects.projectRefusedRunnerCheckout,
        "UPGRADE_RUNNER" to Projects.projectRefusedOldRunner,
        "START_NEW_RUN" to Projects.projectRefusedClosedBaseline,
        "FIX_CODEBASE_CONFIG" to Projects.projectRefusedCodebaseConfig,
        "ASSIGN_ON_FORK_RUNNER" to Projects.projectRefusedForkRunner,
        "FORK_OUTSIDE_PROJECT" to Projects.projectRefusedForkOutside,
    )

    /** The source refusal code's fixAction (shared SOURCE_FIX_ACTIONS), which pairs it with its diagnosis. */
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

    private val CHECK_EXITED = Regex("^acceptance command exited (-?\\d+); expected (-?\\d+)$")

    private fun firstLine(text: String?): String? =
        text?.split('\n')?.map { it.trim() }?.firstOrNull { it.isNotEmpty() }

    private val REQUEST_ID = Regex("""\s*\(request_id: [^()]*\)\.?$""")

    /** The provider's words as a sentence quotes them: without the request id, which Show details keeps, or the full stop. */
    private fun quotedSaid(said: String?): String? =
        firstLine(said)?.replace(REQUEST_ID, "")?.removeSuffix(".")?.takeIf { it.isNotEmpty() }

    /** The branch a full ref names; a ref outside `refs/heads/` comes back whole (shared branchName). */
    private fun branchName(ref: String?): String? = ref?.removePrefix("refs/heads/")?.takeIf { it.isNotEmpty() }

    private fun setupBody(code: String?, machine: String, engine: String, error: String?, l10n: OrbitL10n): String = when (code) {
        "ENGINE_NOT_INSTALLED" -> l10n.t(Sessions.failureSetupEngineNotInstalled, mapOf("engine" to engine, "machine" to machine))
        "RUNNER_TOO_OLD" -> l10n.t(Sessions.failureSetupRunnerTooOld)
        "WORK_DIR_UNUSABLE" -> l10n.t(Sessions.failureSetupWorkDirUnusable, mapOf("machine" to machine))
        "CHECK_TOOL_MISSING" -> l10n.t(Sessions.failureSetupCheckToolMissing, mapOf("machine" to machine))
        else -> SOURCE_FIX_ACTIONS[code]?.let(FIX_ACTION_WHY_KEYS::get)?.let { l10n.t(it) }
            ?: error ?: l10n.t(Sessions.failureSetupDefault, mapOf("machine" to machine))
    }

    private fun genericBody(error: String?, l10n: OrbitL10n): String {
        if (error == null) return l10n.t(Sessions.failureGenericNoReason)
        val message = error.replaceFirst(Regex("""^(?:AI_APICallError|AI\.Error|Upstream request failed): """), "")
        return when {
            Regex("""^Free usage limit reached(?:\.|$)""").containsMatchIn(message) ->
                l10n.t(if ("OpenCode Go" in message) Sessions.failureOpenCodeFreeLimit else Sessions.failureFreeLimit)
            Regex("""^Model \S+ has been deprecated(?:\.|$)""").containsMatchIn(message) -> l10n.t(Sessions.failureModelDeprecated)
            Regex("""^Model is unavailable(?:\.|$)""").containsMatchIn(message) -> l10n.t(Sessions.failureModelUnavailable)
            Regex("""^Unexpected server error(?:\.|$)""").containsMatchIn(message) -> l10n.t(Sessions.failureUnexpectedServer)
            else -> error
        }
    }

    fun card(input: Input, l10n: OrbitL10n = en): Card {
        val cls = knownClass(input.reason?.cls)
        val code = input.reason?.code
        val error = firstLine(input.error)
        val defaultProvider = l10n.t(Sessions.failureDefaultProvider)
        val isDefaultProvider = input.provider.isNullOrEmpty() || input.provider == "The provider" || input.provider == defaultProvider
        val provider = if (isDefaultProvider) defaultProvider else input.provider!!
        val providerLower = if (isDefaultProvider) l10n.t(Sessions.failureDefaultProviderLower) else provider
        val providerShort = if (isDefaultProvider) l10n.t(Sessions.failureDefaultProviderShort) else provider
        val engine = input.engine?.takeIf { it.isNotEmpty() } ?: l10n.t(Sessions.failureDefaultEngine)
        val machine = input.machine?.takeIf { it.isNotEmpty() } ?: l10n.t(Sessions.failureDefaultMachine)
        val armed = !input.retrying.isNullOrEmpty()
        val retrySentence = if (armed) l10n.t(Sessions.failureTryingAgain, mapOf("retrying" to input.retrying!!)) else ""
        val retry = if (armed) " $retrySentence" else ""
        val or = { main: Action, second: Action ->
            if (armed) listOf(Action.TRY_NOW, Action.TURN_OFF_AUTO_RETRY) else listOf(main, second)
        }
        return when (cls) {
            "HARNESS" -> {
                val ran = if (armed) "" else " " + l10n.t(if (input.workRan) Sessions.failureHarnessWorkRan else Sessions.failureHarnessNothingRan)
                Card(l10n.t(Sessions.failureHarnessTitle), "${l10n.t(Sessions.failureHarnessBodyBase)}$retry$ran",
                    if (armed) Tone.GREY else Tone.RED, or(if (input.workRan) Action.CONTINUE else Action.TRY_AGAIN, Action.CHAT_ABOUT_THIS))
            }
            "PROVIDER_LIMIT" -> {
                val limit = input.limit?.takeIf { it.isNotEmpty() } ?: l10n.t(Sessions.failureDefaultLimit)
                val usedUp = input.account?.takeIf { it.isNotEmpty() }
                    ?.let { l10n.t(Sessions.failureLimitBodyAccount, mapOf("account" to it, "provider" to providerLower)) }
                    ?: l10n.t(Sessions.failureLimitBodyGeneric, mapOf("provider" to providerLower))
                val resets = input.resets?.takeIf { it.isNotEmpty() }
                    ?.let { " " + l10n.t(Sessions.failureLimitResets, mapOf("resets" to it)) } ?: ""
                Card(l10n.t(Sessions.failureLimitTitle, mapOf("limit" to limit)), "$usedUp$resets",
                    Tone.GREY, listOf(Action.AUTO_RETRY, Action.SWITCH_ACCOUNT_OR_MODEL),
                    autoRetryNote = if (armed) retrySentence else null)
            }
            "PROVIDER_UNAVAILABLE" -> Card(l10n.t(Sessions.failureUnavailableTitle),
                l10n.t(Sessions.failureUnavailableBody, mapOf("provider" to provider)),
                Tone.GREY, listOf(Action.AUTO_RETRY, Action.RETRY_ON_MODEL), autoRetryNote = if (armed) retrySentence else null)
            "AUTH" -> {
                val actions = or(if (code == "ACCOUNT_ACTION_REQUIRED" && input.keyBalance) Action.VIEW_KEY_AND_BALANCE
                    else Action.OPEN_MACHINES_AND_MODELS, Action.TRY_AGAIN)
                if (code == "CREDENTIAL_REFUSED" && !input.apiKey) {
                    val named = input.engine?.takeIf { it.isNotEmpty() }
                    Card(l10n.t(Sessions.failureAuthSignInTitle, mapOf("engine" to (named ?: l10n.t(Sessions.failureDefaultEngineLower)))),
                        l10n.t(Sessions.failureAuthSignInBody, mapOf("machine" to machine, "engine" to (named ?: l10n.t(Sessions.failureDefaultEngineShort)))) + retry,
                        Tone.AMBER, actions)
                } else {
                    val said = quotedSaid(input.reason?.said)
                    val saidPart = said?.let { l10n.t(Sessions.failureAuthAccountSaid, mapOf("provider" to provider, "said" to it)) + " " } ?: ""
                    Card(l10n.t(Sessions.failureAuthAccountTitle, mapOf("provider" to provider)),
                        saidPart + l10n.t(Sessions.failureAuthAccountFix, mapOf("provider" to providerShort)) + retry,
                        Tone.AMBER, actions)
                }
            }
            "SETUP" -> Card(l10n.t(Sessions.failureSetupTitle, mapOf("machine" to machine)),
                setupBody(code, input.machine?.takeIf { it.isNotEmpty() } ?: l10n.t(Sessions.failureDefaultMachineLower), engine, error, l10n) +
                    if (armed) ".$retry" else "",
                Tone.AMBER, or(Action.OPEN_THE_RUNNER, Action.START_IT_AGAIN))
            "REQUEST" -> Card(l10n.t(Sessions.failureRequestTitle, mapOf("provider" to provider)),
                l10n.t(Sessions.failureRequestBody),
                Tone.AMBER, listOf(Action.EDIT_MESSAGE, Action.SHOW_DETAILS))
            "TASK_CHECK" -> {
                val exited = CHECK_EXITED.find(input.error?.trim() ?: "")
                val bodyBase = if (exited != null)
                    l10n.t(Sessions.failureTaskCheckBodyExited, mapOf("actual" to exited.groupValues[1], "expected" to exited.groupValues[2]))
                else l10n.t(Sessions.failureTaskCheckBodyDefault)
                Card(l10n.t(Sessions.failureTaskCheckTitle), "$bodyBase$retry",
                    Tone.RED, or(Action.VIEW_CHECK_OUTPUT, Action.START_IT_AGAIN))
            }
            "POLICY_GATE" -> Card(l10n.t(Sessions.failurePolicyGateTitle),
                if (code == "FORK_IN_BOUND_PROJECT") l10n.t(FIX_ACTION_WHY_KEYS.getValue("FORK_OUTSIDE_PROJECT"))
                else l10n.t(Sessions.failurePolicyGateBody, mapOf("branch" to (branchName(input.branch) ?: l10n.t(Sessions.failureDefaultBranch)))),
                Tone.GREY, listOf(Action.OPEN_THE_PREREQUISITE, Action.CHAT_ABOUT_THIS))
            else -> Card(l10n.t(Sessions.failureGenericTitle), "${genericBody(error, l10n)}$retry",
                if (armed) Tone.GREY else Tone.RED, or(Action.TRY_AGAIN, Action.CHAT_ABOUT_THIS))
        }
    }

    /**
     * The phone alert's line for a failure: its card's title, never the raw error, which an engine may have filled with
     * the agent's own sentence. Null for a project rule that stopped the run on purpose: that is a wait, not a failure.
     */
    fun alert(input: Input, l10n: OrbitL10n = en): String? {
        val cls = knownClass(input.reason?.cls)
        if (cls == "POLICY_GATE") return null
        val title = card(input, l10n).title
        return if (cls != null) l10n.t(Sessions.failureAlertPrefix, mapOf("title" to title)) else title
    }
}
