package io.orbitd.android.core.cards

/**
 * What every client says for each failure class: the card in the conversation, the mark in the session list, and the
 * phone alert (the session failure reasons plan, §4.2; the board the owner approved on 2026-12-18,
 * docs/mocks/session-failure-cards, with its two fixes). This is `@orbit/shared`'s sessionFailureCopy.ts word for word;
 * sessionFailureCopy.golden.json holds the same table as data, and SessionFailureCopyParityTest holds this file to it.
 * Change a word here, in the golden file and in every other implementation together.
 */
object SessionFailureCopy {

    /** The failure classes (shared sessionFailureReason.ts SESSION_FAILURE_CLASSES), in their order there. */
    val CLASSES = listOf("HARNESS", "PROVIDER_LIMIT", "PROVIDER_UNAVAILABLE", "AUTH", "SETUP", "REQUEST", "TASK_CHECK", "POLICY_GATE")

    /** The card's and mark's colour: red x, amber hand, grey clock. */
    enum class Tone { RED, AMBER, GREY }

    /** The glyph a mark draws: the x of Failed, the hand of Needs you, or a clock for a failure that is only a wait. */
    enum class MarkIcon { X, HAND, CLOCK }

    /** A failure class's mark (shared SESSION_FAILURE_MARKS). */
    enum class Mark(val word: String, val tone: Tone, val icon: MarkIcon) {
        ORBIT_ERROR("Orbit error", Tone.RED, MarkIcon.X),
        LIMIT_REACHED("Limit reached", Tone.GREY, MarkIcon.CLOCK),
        PROVIDER_UNAVAILABLE("Provider unavailable", Tone.GREY, MarkIcon.CLOCK),
        SIGN_IN_NEEDED("Sign-in needed", Tone.AMBER, MarkIcon.HAND),
        SETUP_NEEDED("Setup needed", Tone.AMBER, MarkIcon.HAND),
        MESSAGE_REFUSED("Message refused", Tone.AMBER, MarkIcon.HAND),
        CHECK_FAILED("Check failed", Tone.RED, MarkIcon.X),
        WAITING_FOR_PREREQUISITE("Waiting for prerequisite", Tone.GREY, MarkIcon.CLOCK),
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
    fun markOf(cls: String?): Mark? = knownClass(cls)?.let(CLASS_MARKS::get)

    /** A card action, by the label the golden table gives it (shared SESSION_FAILURE_ACTION_LABELS). `{model}` is the
     * composer's next model. */
    enum class Action(val label: String) {
        TRY_NOW("Try now"),
        TURN_OFF_AUTO_RETRY("Turn off auto-retry"),
        TRY_AGAIN("Try again"),
        CONTINUE("Continue"),
        CHAT_ABOUT_THIS("Chat about this"),
        /** A switch, not a button. */
        AUTO_RETRY("Auto-retry"),
        SWITCH_ACCOUNT_OR_MODEL("Switch account or model"),
        RETRY_ON_MODEL("Retry on {model}"),
        OPEN_MACHINES_AND_MODELS("Open Machines & models"),
        OPEN_THE_RUNNER("Open the runner"),
        START_IT_AGAIN("Start it again"),
        EDIT_MESSAGE("Edit message"),
        SHOW_DETAILS("Show details"),
        VIEW_CHECK_OUTPUT("View check output"),
        OPEN_THE_PREREQUISITE("Open the prerequisite"),
    }

    /** The rows under Show details, on every card (shared SESSION_FAILURE_DETAILS). */
    object Details {
        const val summary = "Show details"
        const val code = "Code:"
        const val sessionId = "Session id:"
        const val copy = "Copy"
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
    fun providerName(provider: String?, label: String? = null): String =
        PROVIDER_NAMES[provider] ?: (label?.takeIf { it.isNotEmpty() } ?: "The provider")

    /** A refused start's one-line diagnosis, per fixAction (shared SOURCE_FIX_ACTION_WHY): which of the contract's
     * situations this is, before the next step says what to do about it. */
    private val FIX_ACTION_WHY = mapOf(
        "BIND_CODEBASE" to "This project has no repository bound to it, so there is nothing to start from.",
        "FIX_WORKSPACE_REPO" to "The workspace this run belongs to is not the repository this project starts from.",
        "RETRY_OR_FIX_CREDENTIALS" to "The runner could not reach the repository this ref lives in.",
        "CLONE_WORKSPACE_REPO" to "The work folder is not a git checkout of the project’s repository.",
        "FIX_WORKSPACE_REMOTE" to "The checkout on this machine does not have the git remote this project reads from.",
        "FIX_REF" to "Its baseline is a branch that doesn’t exist yet — this project’s integration line has not been created.",
        "RESTORE_COMMIT" to "The commit this run was pinned to is missing from the runner’s repository.",
        "SYNC_INTEGRATION_LINE" to "A prerequisite has landed, but the line this run starts from has not absorbed it yet.",
        "ENABLE_ISOLATION" to "The runner could not create an isolated worktree on the pinned commit.",
        "FIX_RUNNER_CHECKOUT" to "The runner could not create or restore this run’s checkout — a full disk or a stale path on that machine, not this run’s baseline.",
        "UPGRADE_RUNNER" to "This runner is too old to start from a pinned project commit.",
        "START_NEW_RUN" to "That baseline is closed to a second resolution, so this run cannot be restarted.",
        "FIX_CODEBASE_CONFIG" to "This project’s repository binding is not valid.",
        "ASSIGN_ON_FORK_RUNNER" to "This task starts from a session’s snapshot, which exists only on that session’s machine.",
        "FORK_OUTSIDE_PROJECT" to "This project starts every task from its own line, so a task cannot start from a session’s snapshot here.",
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

    /** The branch a full ref names; a ref outside `refs/heads/` comes back whole (shared branchName). */
    private fun branchName(ref: String?): String? = ref?.removePrefix("refs/heads/")?.takeIf { it.isNotEmpty() }

    private fun setupBody(code: String?, machine: String, engine: String, error: String?): String = when (code) {
        "ENGINE_NOT_INSTALLED" -> "$engine isn’t installed on $machine"
        "RUNNER_TOO_OLD" -> "Waiting for a newer runner"
        "WORK_DIR_UNUSABLE" -> "The working directory on $machine can’t be used"
        "CHECK_TOOL_MISSING" -> "The task’s check needs a tool that isn’t installed on $machine"
        else -> SOURCE_FIX_ACTIONS[code]?.let(FIX_ACTION_WHY::get) ?: error ?: "$machine couldn’t start this run"
    }

    /** The card for one failure. An unknown class, or none, draws "This run failed" with the engine's or runner's words. */
    fun card(input: Input): Card {
        val cls = knownClass(input.reason?.cls)
        val code = input.reason?.code
        val error = firstLine(input.error)
        val provider = input.provider?.takeIf { it.isNotEmpty() } ?: "The provider"
        val engine = input.engine?.takeIf { it.isNotEmpty() } ?: "The engine"
        val machine = input.machine?.takeIf { it.isNotEmpty() } ?: "This runner"
        val armed = !input.retrying.isNullOrEmpty()
        // A retry the server has armed is said, and offered, the same way on every class whose card has no switch of its own.
        val retry = if (armed) " Trying again ${input.retrying}." else ""
        val or = { main: Action, second: Action ->
            if (armed) listOf(Action.TRY_NOW, Action.TURN_OFF_AUTO_RETRY) else listOf(main, second)
        }
        return when (cls) {
            "HARNESS" -> {
                val ran = if (armed) "" else if (input.workRan) " Some steps had already run. Continue picks up from there."
                    else " Nothing had run yet, so it's safe to try again."
                Card("Orbit hit a problem", "This wasn't caused by your message or your task.$retry$ran",
                    if (armed) Tone.GREY else Tone.RED, or(if (input.workRan) Action.CONTINUE else Action.TRY_AGAIN, Action.CHAT_ABOUT_THIS))
            }
            "PROVIDER_LIMIT" -> Card(
                "${input.limit?.takeIf { it.isNotEmpty() } ?: "Usage"} limit reached",
                "${input.account?.takeIf { it.isNotEmpty() }?.let { "$it's" } ?: "The"} limit on ${if (provider == "The provider") "the provider" else provider} is used up." +
                    (input.resets?.takeIf { it.isNotEmpty() }?.let { " It resets $it." } ?: ""),
                Tone.GREY, listOf(Action.AUTO_RETRY, Action.SWITCH_ACCOUNT_OR_MODEL),
                autoRetryNote = if (armed) retry.trim() else null)
            "PROVIDER_UNAVAILABLE" -> Card("Provider unavailable", "$provider couldn't answer. Your message didn't cause this.",
                Tone.GREY, listOf(Action.AUTO_RETRY, Action.RETRY_ON_MODEL), autoRetryNote = if (armed) retry.trim() else null)
            "AUTH" -> {
                val actions = or(Action.OPEN_MACHINES_AND_MODELS, Action.TRY_AGAIN)
                if (code == "CREDENTIAL_REFUSED" && !input.apiKey) {
                    Card("Sign in to ${input.engine?.takeIf { it.isNotEmpty() } ?: "the engine"}",
                        "$machine's ${input.engine?.takeIf { it.isNotEmpty() } ?: "engine"} sign-in was refused. Sign in again, then retry.$retry",
                        Tone.AMBER, actions)
                } else {
                    val said = firstLine(input.reason?.said)?.removeSuffix(".")
                    Card("$provider account needs attention",
                        (said?.let { "$provider said: \"$it\". " } ?: "") +
                            "Fix it in your ${if (provider == "The provider") "provider" else provider} account, then retry.$retry",
                        Tone.AMBER, actions)
                }
            }
            "SETUP" -> Card("$machine isn't ready for this run",
                setupBody(code, input.machine?.takeIf { it.isNotEmpty() } ?: "this runner", engine, error) +
                    if (armed) ".$retry" else "",
                Tone.AMBER, or(Action.OPEN_THE_RUNNER, Action.START_IT_AGAIN))
            "REQUEST" -> Card("$provider refused this message",
                "Sending it again will get the same answer. Change the message and send it.",
                Tone.AMBER, listOf(Action.EDIT_MESSAGE, Action.SHOW_DETAILS))
            "TASK_CHECK" -> {
                val exited = CHECK_EXITED.find(input.error?.trim() ?: "")
                Card("The task's check failed",
                    (if (exited != null) "The command exited with ${exited.groupValues[1]}. The task expects ${exited.groupValues[2]}."
                        else "The command didn't exit the way the task expects.") + retry,
                    Tone.RED, or(Action.VIEW_CHECK_OUTPUT, Action.START_IT_AGAIN))
            }
            "POLICY_GATE" -> Card("Waiting for a prerequisite",
                if (code == "FORK_IN_BOUND_PROJECT") FIX_ACTION_WHY.getValue("FORK_OUTSIDE_PROJECT")
                else "${branchName(input.branch) ?: "The project's branch"} doesn't have the work this task depends on yet. Orbit stopped the run before it started.",
                Tone.GREY, listOf(Action.OPEN_THE_PREREQUISITE, Action.CHAT_ABOUT_THIS))
            else -> Card("This run failed", "${error ?: "No reason was recorded."}$retry",
                if (armed) Tone.GREY else Tone.RED, or(Action.TRY_AGAIN, Action.CHAT_ABOUT_THIS))
        }
    }

    /**
     * The phone alert's line for a failure: its card's title, never the raw error, which an engine may have filled with
     * the agent's own sentence. Null for a project rule that stopped the run on purpose: that is a wait, not a failure.
     */
    fun alert(input: Input): String? {
        val cls = knownClass(input.reason?.cls)
        if (cls == "POLICY_GATE") return null
        val title = card(input).title
        return if (cls != null) "Failed · $title" else title
    }
}
