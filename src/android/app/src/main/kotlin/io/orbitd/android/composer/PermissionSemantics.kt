package io.orbitd.android.composer

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

/**
 * Kotlin mirror of `@orbit/shared` `permissionSemantics.ts`.
 *
 * Resolves a permission mode against the runtime that will honor it — the single answer to
 * "what will this session actually do with an action nobody pre-approved".
 */
internal object PermissionSemanticsTable {
    const val SUPPORT_FULL = "full"
    const val SUPPORT_PARTIAL = "partial"
    const val SUPPORT_NONE = "none"

    const val UNAPPROVED_ASK = "ask"
    const val UNAPPROVED_ALLOW = "allow"
    const val UNAPPROVED_DENY = "deny"

    private const val MODE_DEFAULT = "default"
    private const val MODE_ACCEPT_EDITS = "acceptEdits"
    private const val MODE_PLAN = "plan"
    private const val MODE_AUTO = "auto"
    private const val MODE_DONT_ASK = "dontAsk"
    private const val MODE_BYPASS = "bypassPermissions"

    private val ASK_MODES = setOf(MODE_DEFAULT, MODE_ACCEPT_EDITS, MODE_PLAN)
    private val ALLOW_MODES = setOf(MODE_AUTO, MODE_BYPASS)

    val AUTO_CAPABLE_CLAUDE_MODELS = setOf(
        "claude-opus-5-5",
        "claude-opus-5",
        "claude-fable-5-2",
        "claude-fable-5-1",
        "claude-fable-5",
        "claude-sonnet-5-5",
        "claude-sonnet-5",
        "claude-haiku-5-5",
    )

    val ROOT_REFUSED_PERMISSION_MODES = setOf(MODE_BYPASS)
    const val ROOT_FALLBACK_PERMISSION_MODE = MODE_AUTO

    data class Semantics(
        val mode: String,
        val unapproved: String,
        val approvalSupport: String,
        val honored: Boolean,
        val note: String? = null,
        val shortNote: String? = null,
    )

    fun runtimeApprovalSupport(provider: String): String = when (provider) {
        ProviderEngines.CLAUDE, ProviderEngines.ANTIGRAVITY, ProviderEngines.PI -> SUPPORT_FULL
        ProviderEngines.KIMI, ProviderEngines.CODEX, ProviderEngines.DSH, ProviderEngines.GROK, ProviderEngines.CURSOR -> SUPPORT_PARTIAL
        else -> SUPPORT_NONE
    }

    fun autoAvailable(
        runtime: String,
        model: String,
        customProvider: Boolean = false,
        modelCatalog: JsonObject? = null,
    ): Boolean {
        if (runtime != ProviderEngines.CLAUDE || customProvider) return true
        val row = modelCatalog?.objects(runtime)?.firstOrNull { it.text("value") == model }
        if (row != null && row["permissionModes"] is JsonArray) {
            return MODE_AUTO in row.strings("permissionModes")
        }
        return model in AUTO_CAPABLE_CLAUDE_MODELS
    }

    fun permissionModeAvailableOnRunner(mode: String, runsAsRoot: Boolean? = null): Boolean =
        runsAsRoot != true || mode !in ROOT_REFUSED_PERMISSION_MODES

    fun derivePermissionSemantics(
        provider: String,
        permissionMode: String? = null,
        model: String? = null,
        runsAsRoot: Boolean? = null,
        modelCatalog: JsonObject? = null,
    ): Semantics {
        val mode = permissionMode ?: MODE_DONT_ASK
        val approvalSupport = runtimeApprovalSupport(provider)

        if (provider == ProviderEngines.GROK) {
            if (mode !in ProviderEngines.GROK_PERMISSION_MODES) {
                return Semantics(mode, UNAPPROVED_DENY, approvalSupport, honored = false,
                    note = "Grok Build does not support this permission mode.")
            }
            val unapproved = when (mode) {
                MODE_BYPASS, MODE_AUTO -> UNAPPROVED_ALLOW
                MODE_DONT_ASK, MODE_PLAN -> UNAPPROVED_DENY
                else -> UNAPPROVED_ASK
            }
            return Semantics(mode, unapproved, approvalSupport, honored = true)
        }

        // PI runs cleanly as root without Claude Code's root refusal, and enforces all six modes
        // through Orbit's fail-closed `orbit-gate.ts` extension.
        if (provider == ProviderEngines.PI) {
            val pi = ProviderEngines.cliName(ProviderEngines.PI)
            if (mode !in ProviderEngines.PI_PERMISSION_MODES) {
                return Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_DENY,
                    approvalSupport = approvalSupport,
                    honored = false,
                    note = "$pi does not support this permission mode. Session configuration is rejected; " +
                        "use Default, Accept Edits, Plan, Auto, Don’t Ask or Bypass.",
                    shortNote = "unsupported on $pi; session configuration is rejected",
                )
            }
            return when (mode) {
                MODE_BYPASS -> Semantics(mode, UNAPPROVED_ALLOW, approvalSupport, honored = true)
                MODE_AUTO -> Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_ALLOW,
                    approvalSupport = approvalSupport,
                    honored = true,
                    note = "Edits and commands inside the workspace run in Orbit’s sandbox without asking. " +
                        "Orbit’s routine classifier allows routine work itself and asks you via an approval card " +
                        "before boundary crossings, high-impact actions, or third-party MCP tools.",
                )
                MODE_ACCEPT_EDITS -> Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_ASK,
                    approvalSupport = approvalSupport,
                    honored = true,
                    note = "Edits inside the workspace run without asking. Commands, writes outside the workspace, " +
                        "and third-party MCP tools ask you first.",
                )
                MODE_DEFAULT -> Semantics(mode, UNAPPROVED_ASK, approvalSupport, honored = true)
                MODE_PLAN -> Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_DENY,
                    approvalSupport = approvalSupport,
                    honored = true,
                    note = "$pi plans without modifying files: edits, shell commands, and mutating MCP tools " +
                        "are refused without asking.",
                )
                else -> Semantics(mode, UNAPPROVED_DENY, approvalSupport, honored = true)
            }
        }

        if (provider == ProviderEngines.DSH) {
            if (mode !in ProviderEngines.DSH_PERMISSION_MODES) {
                return Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_DENY,
                    approvalSupport = approvalSupport,
                    honored = false,
                    note = "DeepSeek Harness does not support this permission mode. Session configuration is " +
                        "rejected; use Default, Auto or Don’t Ask.",
                    shortNote = "unsupported on DeepSeek Harness; session configuration is rejected",
                )
            }
            fun beyondFiles(outcome: String) =
                "Reading files, web tools and Orbit’s MCP tools run without asking, and so do commands that " +
                    "write no files, network ones included — except a push, a remote shell, an HTTP write, a " +
                    "GitHub, cluster, cloud or service change, a privilege change or a publish, which $outcome; " +
                    "subagents are not available."
            return when (mode) {
                MODE_AUTO -> Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_ALLOW,
                    approvalSupport = approvalSupport,
                    honored = true,
                    note = "Edits and commands inside the workspace and temporary directories run without asking. " +
                        "A command that must write elsewhere runs outside the file sandbox: Orbit allows a " +
                        "routine one itself (a commit in an isolated worktree, a build cache) and asks you " +
                        "about the rest, such as a push or an install. Third-party MCP tools ask you first. " +
                        beyondFiles("ask you first"),
                )
                MODE_DEFAULT -> Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_ASK,
                    approvalSupport = approvalSupport,
                    honored = true,
                    note = "Files are read-only: each write, by a tool or a command, asks you once before it runs. " +
                        beyondFiles("ask you first"),
                )
                else -> Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_DENY,
                    approvalSupport = approvalSupport,
                    honored = true,
                    note = "Files are read-only and every write is refused without asking. " + beyondFiles("are refused"),
                )
            }
        }

        if (provider == ProviderEngines.CURSOR) {
            val cursor = ProviderEngines.cliName(ProviderEngines.CURSOR)
            val supported = "use Accept Edits, Plan, Auto, Don’t Ask or Bypass."
            if (mode !in CursorRuntime.PERMISSION_MODES) {
                return Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_DENY,
                    approvalSupport = approvalSupport,
                    honored = false,
                    note = if (mode == MODE_DEFAULT) {
                        "$cursor cannot ask before it edits a file: it writes inside the workspace without " +
                            "asking in every mode. Session configuration is rejected; $supported"
                    } else {
                        "$cursor does not support this permission mode. Session configuration is rejected; $supported"
                    },
                    shortNote = "unsupported on $cursor; session configuration is rejected",
                )
            }
            return when (mode) {
                MODE_BYPASS -> Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_ALLOW,
                    approvalSupport = approvalSupport,
                    honored = true,
                    note = "Nothing asks. If your Cursor team turns off Run Everything, $cursor still sends requests, " +
                        "and Orbit asks you.",
                )
                MODE_AUTO -> Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_ALLOW,
                    approvalSupport = approvalSupport,
                    honored = true,
                    note = "Edits inside the workspace and in temporary directories run without asking and are not reviewed. " +
                        "Orbit allows a routine command itself and asks you about the rest, such as a push or an install, " +
                        "and about other edits, MCP tools and web fetches.",
                )
                MODE_ACCEPT_EDITS -> Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_ASK,
                    approvalSupport = approvalSupport,
                    honored = true,
                    note = "Edits inside the workspace and in temporary directories run without asking. Other edits, " +
                        "commands, MCP tools and web fetches ask you first, except the few $cursor allows on its own, " +
                        "such as `ls`.",
                )
                MODE_PLAN -> Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_DENY,
                    approvalSupport = approvalSupport,
                    honored = true,
                    note = "$cursor plans without writing files, and every command, edit, MCP tool and web fetch it asks " +
                        "to run is refused without asking. Orbit’s own tools run, except a write, which Plan refuses on " +
                        "every engine. If it switches itself out of Plan, Orbit stops the turn.",
                )
                else -> Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_DENY,
                    approvalSupport = approvalSupport,
                    honored = false,
                    note = "Commands, MCP tools, web fetches and other edits that would ask are refused without asking, but $cursor " +
                        "edits files inside the workspace and in temporary directories without asking in every mode, so those " +
                        "edits still run.",
                    shortNote = "partly enforced, edits inside the workspace still run",
                )
            }
        }

        if (!permissionModeAvailableOnRunner(mode, runsAsRoot)) {
            val refused = "This runner is deployed as root, and Claude Code refuses Bypass under root."
            if (model != null && !autoAvailable(provider, model, false, modelCatalog)) {
                return Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_ASK,
                    approvalSupport = approvalSupport,
                    honored = false,
                    note = "$refused This model has no Auto, so the session runs as Default instead: you are asked " +
                        "before an action nobody pre-approved.",
                    shortNote = "unavailable on a root runner",
                )
            }
            return Semantics(
                mode = mode,
                unapproved = UNAPPROVED_ALLOW,
                approvalSupport = approvalSupport,
                honored = false,
                note = "$refused The session runs as Auto instead, which runs without stopping for a person.",
                shortNote = "unavailable on a root runner",
            )
        }

        if (mode == MODE_AUTO && model != null && !autoAvailable(provider, model, false, modelCatalog)) {
            return Semantics(
                mode = mode,
                unapproved = UNAPPROVED_ASK,
                approvalSupport = approvalSupport,
                honored = false,
                note = "Auto is not available on this model. The session runs as Default instead, so you are " +
                    "asked before an action nobody pre-approved.",
                shortNote = "not available on this model, runs as Default",
            )
        }

        if (provider == ProviderEngines.CODEX && mode !in ASK_MODES && mode !in ALLOW_MODES) {
            return Semantics(
                mode = mode,
                unapproved = UNAPPROVED_ALLOW,
                approvalSupport = approvalSupport,
                honored = false,
                note = "Don't Ask is not enforced on Codex: it takes no allowlist, so approvals stay off and " +
                    "actions you have not pre-approved still run.",
                shortNote = "not enforced here, everything is allowed",
            )
        }

        if (mode in ALLOW_MODES) {
            return Semantics(mode, UNAPPROVED_ALLOW, approvalSupport, honored = true)
        }

        if (mode in ASK_MODES) {
            if (approvalSupport == SUPPORT_NONE) {
                return Semantics(
                    mode = mode,
                    unapproved = UNAPPROVED_DENY,
                    approvalSupport = approvalSupport,
                    honored = false,
                    note = "This runtime cannot ask for approval, so actions you have not pre-approved are " +
                        "denied instead of prompting you.",
                    shortNote = "not enforced here, unapproved actions are denied",
                )
            }
            val note = if (approvalSupport == SUPPORT_PARTIAL) {
                if (provider == ProviderEngines.CODEX) {
                    "Codex asks before running commands and applying patches; commands it considers " +
                        "safe and read-only run without asking."
                } else {
                    "This runtime decides which tools warrant a prompt; the ones it considers safe " +
                        "run without asking."
                }
            } else {
                null
            }
            return Semantics(mode, UNAPPROVED_ASK, approvalSupport, honored = true, note = note)
        }

        return Semantics(
            mode = mode,
            unapproved = UNAPPROVED_DENY,
            approvalSupport = approvalSupport,
            honored = true,
            note = if (approvalSupport == SUPPORT_PARTIAL) "Tools this runtime considers safe still run without a prompt." else null,
        )
    }
}
