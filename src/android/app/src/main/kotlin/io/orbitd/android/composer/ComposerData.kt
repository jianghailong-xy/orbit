package io.orbitd.android.composer

import io.orbitd.android.core.protocol.SessionFacts
import io.orbitd.android.core.promptoptimizer.PromptOptimizerState
import io.orbitd.android.core.cards.ClaudeRegion
import io.orbitd.android.core.cards.ClaudeRegionCopy
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.realtime.ConnectionState
import io.orbitd.android.core.realtime.SessionState
import io.orbitd.android.management.AccountCopy
import io.orbitd.android.management.CodexLogins
import io.orbitd.android.management.EngineAccounts
import io.orbitd.android.management.ProviderPools
import io.orbitd.android.management.RunnerCopy
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.UsageRow
import io.orbitd.android.management.accountSnapshot
import io.orbitd.android.management.accountSnapshotReported
import io.orbitd.android.management.antigravityModelBuckets
import io.orbitd.android.management.bindingRow
import io.orbitd.android.management.cursorUsageLimit
import io.orbitd.android.management.usageRows
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.reader.WorktreeBarLogic
import io.orbitd.android.tasks.resolvedRunState

internal fun JsonObject.text(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull
internal fun JsonObject.flag(key: String) = (get(key) as? JsonPrimitive)?.booleanOrNull
internal fun JsonObject.objects(key: String) = (get(key) as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
internal fun JsonObject.strings(key: String) = (get(key) as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }

@Serializable
data class StagedAttachment(val id: String, val name: String, val mime: String, val size: Int = 0,
    val uri: String? = null, val source: String = "file", val remoteId: String? = null)

/** Written BEFORE a POST. Endpoint and body are immutable across lost responses and cold starts. [afterSeq]: the newest seq the
 * conversation held at the press, after which its echo is looked for (web `pending.afterSeq`); null where it was not known, and then
 * no echo settles it. */
@Serializable
data class PendingSend(val clientTurnId: String, val endpoint: String, val body: JsonObject,
    val text: String, val attachments: List<StagedAttachment> = emptyList(), val afterSeq: Long? = null)

/** A message the server took, drawn as the ordinary bubble until what the server made of it is on screen: the queue's listing names
 * its turn, or its echo lands (web's accepted bubble after `dropPendingSend`). [opening] is true for a new session's first message
 * handed over from `NewSessionComposer` (whose create response carries no `turnId` yet; settled once the server lists the opening
 * turn or echoes the first user event). Not saved: after a restart the server's rows draw it. */
data class SentMessage(val turnId: String, val words: String, val attachments: List<StagedAttachment>, val afterSeq: Long?,
    val opening: Boolean = false)

/** What a new session's draft hands over to the newly opened session page (iOS `adoptCreatedSession`): the created session's detail,
 * the runner's catalog already loaded, and the opening message so it stays drawn seamlessly until `turns?view=active` or its echo lands. */
data class CreatedSessionSeed(val id: String, val detail: JsonObject, val opening: SentMessage? = null, val catalog: ComposerCatalog? = null)

@Serializable
data class ComposerDraft(val text: String = "", val selectionStart: Int = 0, val selectionEnd: Int = 0,
    val attachments: List<StagedAttachment> = emptyList(), val pending: PendingSend? = null,
    val resumeConfig: JsonObject = JsonObject(emptyMap()), val createdSessionId: String? = null,
    /** The `@`/`#` chips in [text], by the title the box shows: which session, project or task each was picked for ([ComposerRefs]). */
    val refs: Map<String, PickedReference> = emptyMap(),
    /** [pending] has not been sent and waits for an answer to Orbit's offer under it ([OrbitModelCard]). */
    val held: Boolean = false)

data class DraftTarget(val workspaceId: String, val folderId: String? = null, val runnerId: String? = null,
    /** A page's chat whose first message opens it through the page's own door ([ChatDoor]): "drive". Its draft is its own. */
    val chat: String? = null,
    /** What the draft reads in place of a workspace row, for a chat whose workspace is hidden or not made yet (the Drive chat's `cloud.seed`). */
    val detail: JsonObject? = null,
    /** The project whose next coordinator this draft starts ([OrbitRoute.coordinatorFor]). Its draft is its own, so what it opens with
     *  never reaches a plain draft of the workspace. */
    val coordinatorFor: String? = null) {
    val isMachineDraft get() = runnerId != null && workspaceId.isEmpty()
    val key get() = if (isMachineDraft) "new-session:runner:${ObjectId.canonical(runnerId!!) ?: runnerId}"
        else if (coordinatorFor != null) "new-coordinator:${ObjectId.canonical(coordinatorFor) ?: coordinatorFor}:${ObjectId.canonical(workspaceId) ?: workspaceId}"
        else if (chat != null) "new-chat:$chat:${ObjectId.canonical(workspaceId) ?: workspaceId}"
        else "new-session:${ObjectId.canonical(workspaceId) ?: workspaceId}:${folderId?.let(ObjectId::canonical) ?: folderId.orEmpty()}"
}

/**
 * How a page's chat (PageChat) sends through the composer: the door its first message opens the chat by — `POST /api/drive/chats`
 * for Drive, in place of `POST /sessions` — and what every later message carries beside its words (`{ driveContext }`). Set on the
 * composer by the page while it shows the chat.
 */
class ChatDoor(
    /** The create's path, under the API's root. */
    val createPath: List<String>,
    /** The create's body from the words, the turn's id, the composer's picks (model, effort, mode) and the files sent. */
    val createBody: (text: String, clientTurnId: String, config: JsonObject, attachmentIds: List<String>) -> JsonObject,
    /** What a later message carries beside its words, or null for nothing. */
    val turnExtra: () -> JsonObject? = { null },
)

data class ComposerState(val draft: ComposerDraft = ComposerDraft(), val loaded: Boolean = false,
    val busy: Boolean = false, val waiting: Boolean = false, val error: String? = null,
    val notice: String? = null, val uploads: Map<String, Float> = emptyMap(),
    val catalog: ComposerCatalog? = null,
    val catalogLoading: Boolean = false, val catalogError: String? = null,
    val acknowledgementPending: Boolean = false,
    /** The outbox's message on its way: its bubble reads `Sending…` while this holds, and `Not sent` — with [notSentReason] under it
     * where one is known — once it does not (docs/mocks/composer-sending-bubble). */
    val sending: Boolean = false, val notSentReason: String? = null,
    /** Orbit's models, for a person with no model of their own; null for anyone else, and until the server has said. */
    val orbit: OrbitStart? = null,
    /** Start free was pressed and the credit is not answered yet; and why the last press gave none. */
    val orbitStarting: Boolean = false, val orbitRefused: String? = null,
    /** The message the server took last, until its own row draws it ([SentMessage]). */
    val sent: SentMessage? = null,
    /** Transient handoff for a session this draft just created, consumed on navigation ([CreatedSessionSeed]). */
    val createdSeed: CreatedSessionSeed? = null,
    /** What the provider picked for the session will do, and when, until the next message goes ([EngineCopy.switchNote]). */
    val switchNote: String? = null,
    /** The tray's presses, by canonical turn id (docs/mocks/steer-tray): a Withdraw — or a Put back's discard of a receipt — asked and
     * not yet answered, and a Steer. */
    val withdrawing: Set<String> = emptySet(), val steering: Set<String> = emptySet(),
    /** What the server confirmed before the queue's listing or the runner says so: a message sent into the running turn, drawn on its
     * way there, and one taken back, gone from the tray — or, put back, from the tail. */
    val steered: Set<String> = emptySet(), val withdrawn: Set<String> = emptySet(),
    /** The prompt optimizer (docs/prompt-optimizer-design.md): the press out, the suggestion, the failure line, and what Use put in the
     * box, for Undo and `optimizedTranslation`. Not saved with the draft: after a restart the text is sent, and translated, as typed. */
    val optimizer: PromptOptimizerState = PromptOptimizerState())

/** Where a credential comes from, as the Provider menu groups it (docs/provider-engine-contract.md §1.3): the engine's own
 * sign-in on the runner, OpenCode's own configuration there, an account pool, or one of the user's keys. */
enum class CredentialKind { LOGIN, OPENCODE, PI, POOL, KEY, TEAM }

/** One credential an engine can run on, as the Provider menu lists it under that engine (web `ProviderChoice`). A key is a
 * choice under every engine that runs it; picking one never changes the engine. [detail] is what a sign-in is, in small type
 * beside it (`opencode auth`; Antigravity's Google account or env key). [fixEngine] is the engine whose page on the runner fixes
 * [unavailable] (OrbitKit `ProviderChoice.fixEngine`), null when none can. [regionBlocked]: [unavailable] is the runner's Claude region
 * (docs/claude-region-check-contract.md §8), which nothing on the page fixes, so the row names no fix — the machine's Claude Code page
 * ([fixEngine]) explains (OrbitKit `ProviderChoice.regionBlocked`). [notice] is what picking it risks, said under it: a Codex pool
 * under Claude Code ([EngineCopy.CODEX_POOL_ON_CLAUDE_NOTICE]; OrbitKit `ProviderChoice.notice`). [noModels]: a key with no models
 * configured ([KeyNoModels]), listed and marked, never landed on for anyone (OrbitKit `ProviderChoice.noModels`). */
data class ProviderOption(val id: String, val label: String, val kind: CredentialKind,
    val models: List<JsonObject>, val unavailable: String? = null, val detail: String? = null, val fixEngine: String? = null,
    val regionBlocked: Boolean = false, val notice: String? = null, val noModels: Boolean = false)

/** An engine as the new session's Engine list shows it (web `EngineChoice`): every credential it runs on here, and the one a pick
 * of it lands on — none for DeepSeek Harness before a DeepSeek key is connected, whose row offers the connection instead. */
data class EngineOption(val engine: String, val providers: List<ProviderOption>, val landing: ProviderOption?,
    val unavailable: String? = null) {
    val label get() = ProviderEngines.cliName(engine)
    /** The engine page that fixes why this engine can't run here — an install, a sign-in, a runner update. */
    val fixEngine get() = landing?.fixEngine?.takeIf { unavailable != null }
    /** [unavailable] is the runner's Claude region ([ProviderOption.regionBlocked]): explained, not fixed. */
    val regionBlocked get() = unavailable != null && landing?.regionBlocked == true
}

/** The words the engine and provider pickers share across the composer and a task's pins (boards 4–6), in English: a credential's name
 * and state are judged by them. The composer draws them through [ComposerWords]. */
object EngineCopy {
    val ENGINE = ENGLISH.t(Sessions.listEngine)
    val CONNECT_DEEPSEEK_KEY = ENGLISH.t(Sessions.pickerConnectDeepSeek)
    /** Where a DeepSeek key is connected: the web's connect page for the DeepSeek preset. */
    const val DEEPSEEK_CONNECT_PATH = "/providers/new/deepseek"
    val ACCOUNT_POOLS = ENGLISH.t(Settings.providersAccountPools)
    /** Under a Codex pool of one's own listed under Claude Code, which runs on its ChatGPT account through Orbit's gateway rather
     * than the Codex CLI (web `CODEX_POOL_ON_CLAUDE_NOTICE`, OrbitKit `SessionProviderChoices.codexPoolOnClaudeNotice`). */
    val CODEX_POOL_ON_CLAUDE_NOTICE = ENGLISH.t(Sessions.pickerCodexPoolNotice)
    val KEY_DELETED = ENGLISH.t(Sessions.pickerKeyDeleted)
    val TURNED_OFF = ENGLISH.t(Settings.sharedLinksTurnedOffWord)
    val AUTOMATIC = ENGLISH.t(Sessions.pickerAutomatic)
    val DEFAULT = ENGLISH.t(Sessions.pickerEffortDefault)
    val OPENCODE_OWN = ENGLISH.t(Sessions.pickerOpenCodeSignIn)
    const val OPENCODE_OWN_DETAIL = "opencode auth"
    val PI_OWN = ENGLISH.t(Sessions.pickerPiConfig)
    const val PI_OWN_DETAIL = "~/.pi/agent"
    /** Why "Pi's own config" can't run: the runner's own Pi configuration holds no credential (web's same row). */
    val PI_NO_KEY = ENGLISH.t(Sessions.pickerNoApiKey)
    /** The Provider row's value for OpenCode's own configuration (OrbitKit `SessionProviderChoices.providerValue`). */
    val OWN_SIGN_IN_VALUE = ENGLISH.t(Sessions.pickerOwnSignIn)
    val WORKSPACE_KEY = ENGLISH.t(Sessions.pickerWorkspaceKey)
    const val ASSIGNEES = "Assignee's"
    const val ENGINE_DEFAULT = "Engine default"
    const val YOUR_KEYS = "Your keys"
    const val YOUR_DEEPSEEK_KEYS = "Your DeepSeek keys"
    const val FIRST_DEEPSEEK_KEY = "first DeepSeek key"
    const val RUNNER_SIGN_IN = "runner sign-in"
    const val OWN_SIGN_IN = "own sign-in"
    fun signInOn(runner: String) = "sign-in on $runner"

    /** What a provider picked for a session will do, and when (A07-19 (a); OrbitKit `TaskRunHandoff.providerSwitchNote`, web
     * `providerSwitchNote`): a run keeps its provider for its whole life, so over a session still going the pick lands on its next
     * turn. Said by the credentials' names, with "uses": the engine stays, only the credential moves. Null when nothing moves. */
    fun switchNote(from: String, to: String, liveRun: Boolean, l10n: OrbitL10n = ENGLISH): String? = when {
        from.isEmpty() || to.isEmpty() || from == to -> null
        liveRun -> l10n.t(Sessions.composerSwitchInFlight, mapOf("from" to from, "to" to to))
        else -> l10n.t(Sessions.composerSwitchNext, mapOf("to" to to))
    }
}

/** One of the runner's accounts of an engine as a row of the account menu (web AccountChoice): its own quota's tightest
 * window, compactly ("5h 12%", an Antigravity bucket by what is left: "gemini-5h 4% left"), "env key" for an Antigravity
 * Default on the runner's own Gemini key, and why it can't take a session. */
data class AccountChoice(val id: String, val label: String, val quota: String? = null, val nearLimit: Boolean = false,
    val unavailable: String? = null)

/** Where a session or a draft on an engine's own sign-in stands among the runner's accounts of it ([ComposerCatalog.accountOn]): on
 * Automatic, or on [account]. */
data class AccountOn(val automatic: Boolean, val account: String)

/** The account of a pool a session spends (iOS `PoolAccount`, f929ab1e4, a0a76a760): its name, its own quota, whether it is the
 * session's own ([current]) or the one the next claim picks, and how many the pool holds. */
data class PoolAccount(val pool: String, val label: String, val usage: JsonObject?, val current: Boolean, val accounts: Int, val shared: Boolean) {
    /** ProviderPools.accountHelp: what the account beside the quota says about itself when asked. */
    fun help(l10n: OrbitL10n) = l10n.t(if (current) Settings.poolAccountHelpRunning else if (shared) Settings.poolAccountHelpStartsKey
        else Settings.poolAccountHelpStartsAccount, mapOf("pool" to pool, "member" to label))
}

/** Every permission mode in the order the board permission-mode-actual, the web and iOS (`AgentDefaults.permissionModes`) list them. */
internal val MODE_ORDER = listOf("default", "plan", "acceptEdits", "auto", "dontAsk", "bypassPermissions")

/**
 * What the composer's pickers judge by: the runner a session runs on (its engines, accounts, model catalogue and quotas) and the
 * account's keys and pools ([providers]: GET /providers with each key's `engines`, and the pools read as providers). [own] is the
 * account's own keys turned off included (GET /providers/mine), read only when a session's key is no longer listed: it tells a
 * key turned off from one deleted. [fleet] is every runner of the account as GET /runners listed them, which says whether Cursor CLI
 * is drawn at all (ProviderEngines.androidShowsEngine); without it, the runner above decides. Everything here is asked of an engine —
 * the session's, fixed for its life — and of a credential that engine runs (docs/provider-engine-contract.md §2).
 */
data class ComposerCatalog(val runner: JsonObject, val providers: List<JsonObject>, val own: List<JsonObject>? = null,
    val fleet: List<JsonObject>? = null) {
    /** The key or pool [provider] names. An engine's own sign-in and OpenCode's own config never match one. */
    fun row(provider: String?): JsonObject? = provider?.takeIf { it !in ProviderEngines.LOGIN_ENGINES && it != ProviderEngines.OPENCODE }
        ?.let { slug -> providers.firstOrNull { it.text("slug") == slug } }
    private fun isPool(row: JsonObject) = row.flag("pool") == true || row["members"] is JsonArray
    fun providerEngines(provider: String?) = ProviderEngines.providerEngines(provider, providers)

    /** The engine [detail] runs on: a session's recorded engine; a draft's pick; else a workspace's last (`lastEngine`) where it
     * runs the provider beside it; else that provider's default engine (contract §1.1, §3.4). */
    fun engineOf(detail: JsonObject): String {
        detail.text("engine")?.takeIf(ProviderEngines::isEngine)?.let { return it }
        val runs = providerEngines(detail.text("provider"))
        detail.text("lastEngine")?.takeIf { ProviderEngines.isEngine(it) && (runs.isEmpty() || it in runs) }?.let { return it }
        return runs.firstOrNull() ?: ProviderEngines.CLAUDE
    }

    private fun health(engine: String) = runner.objects("engines").firstOrNull { it.text("engine") == engine }

    /** Whether [credential] can't run [engine] on this runner for its Claude region (OrbitKit `SessionProviderChoices.regionBlocked`,
     * web `regionBlocker`): the runner's effective verdict is blocked (`region`, docs/claude-region-check-contract.md §6) and the
     * credential talks to Anthropic. Claude Code only (decision ⑥), and it outranks every other reason: no install or sign-in here changes
     * it. A runner that reads no region gates nothing. */
    private fun regionBlocked(engine: String, credential: ClaudeRegion.Credential) = engine == ClaudeRegion.ENGINE &&
        ClaudeRegion.blocked(runner["region"] as? JsonObject) && ClaudeRegion.credentialIsAnthropicBound(credential)
    private fun catalogRows(engine: String) = ((runner["modelCatalog"] as? JsonObject)?.get(engine) as? JsonArray)?.filterIsInstance<JsonObject>()

    fun usage(detail: JsonObject): JsonObject? {
        val provider = detail.text("provider") ?: return null
        if (provider == ProviderEngines.OPENCODE) return null
        // Antigravity's quota travels with its engine health, each Google account's its own; Default's too, which a Default
        // on the machine's Gemini key has none of.
        if (provider == "antigravity") {
            val account = detail.text("account") ?: detail.text("antigravityAccount") ?: EngineAccounts.DEFAULT
            if (account == EngineAccounts.AUTOMATIC) return null
            return accountSnapshot(EngineAccounts.usage(provider, runner), account)
        }
        if (provider !in ProviderEngines.LOGIN_ENGINES) {
            val row = providers.firstOrNull { it.text("slug") == provider } ?: return null
            // A pool's quota is the account the session spends, never the pool's — and none while no account can be named.
            if (isPool(row)) return poolAccount(detail)?.usage
            return row["planUsage"] as? JsonObject // Never borrow a runner login's quota for BYOK.
        }
        val all = runner["planUsage"] as? JsonObject ?: return null
        val snapshot = all[provider] as? JsonObject ?: when (provider) {
            "codex" -> all.takeIf { it.text("provider") == "codex" || it["primary"] is JsonObject || it["secondary"] is JsonObject || it.objects("rateLimits").isNotEmpty() }
            "claude" -> all.takeIf { it.text("provider") in listOf(null, "claude") }
            "kimi" -> all.takeIf { it.text("provider") == "kimi" }
            ProviderEngines.GROK -> all.takeIf { it.text("provider") == ProviderEngines.GROK }
            else -> null
        } ?: return null
        val account = detail.text("account") ?: detail.text("${provider}Account") ?: "default"
        if (account == "automatic") return null // The server has not yet chosen the billed account.
        return if (account == "default") snapshot else (snapshot["accounts"] as? JsonObject)?.get(account) as? JsonObject
    }
    /** ConsoleModel.poolAccount (ProviderPools.sessionAccount, CodexLoginPool.sessionMember): on a pool of one's own ChatGPT accounts,
     * the one the session's detail names (`poolCodexLogin`, matched by its masked id) whatever its state; on any pool, the member its
     * last claim recorded (a shared pool's key, `poolKeyId`); for a draft, or a session no claim has reached yet, the one the next
     * claim picks. Null once the recorded one has left the pool: nobody is guessed. */
    fun poolAccount(detail: JsonObject): PoolAccount? {
        val row = providers.firstOrNull { isPool(it) && it.text("slug") == detail.text("provider") } ?: return null
        val now = System.currentTimeMillis()
        val shared = row.flag("sharedPool") == true
        val pool = if (shared) ProviderPools.shared(row, now) else ProviderPools.own(row, now)
        val login = (detail["poolCodexLogin"] as? JsonObject)?.text("fingerprint")
        val recorded = detail.text(if (shared) "poolKeyId" else "poolMemberProviderId")?.takeIf { it.isNotEmpty() }
        val (member, current) = when {
            login != null && CodexLogins.isLoginPool(pool) -> (pool.members.firstOrNull { it.login?.text("fingerprint") == login } ?: return null) to true
            recorded != null -> (pool.members.firstOrNull { ObjectId.same(it.id, recorded) } ?: return null) to true
            else -> (pool.members.firstOrNull { it.next } ?: return null) to false
        }
        val accounts = if (CodexLogins.isLoginPool(pool)) CodexLogins.logins(pool).size else pool.members.size
        return PoolAccount(pool.label, member.label, member.planUsage, current, accounts, shared)
    }
    /** The runner's slash commands and skills for a session on [engine] (web `slashAssetMatchesEngine`): asked of the engine, never of
     * the provider — a DeepSeek key on Claude Code has Claude Code's. Codex, OpenCode, Antigravity and DeepSeek Harness take none; Kimi
     * Code and Cursor CLI list their own, which the runner reports as the CLI announces them, tagged with the engine. */
    fun slashItems(engine: String, agentId: String?): List<JsonObject> =
        (runner.objects("commands") + runner.objects("skills")).filter { item ->
            (item.text("agentId").isNullOrEmpty() || item.text("agentId") == agentId) && when (engine) {
                ProviderEngines.CODEX, ProviderEngines.OPENCODE, ProviderEngines.ANTIGRAVITY, ProviderEngines.DSH, ProviderEngines.GROK, ProviderEngines.PI -> false
                ProviderEngines.KIMI, ProviderEngines.CURSOR -> item.text("provider") == engine
                else -> item.text("provider") in listOf(null, "claude")
            }
        }.sortedWith(compareBy({ it.flag("builtin") == true }, { it.text("name")?.lowercase() }))

    /**
     * The models a session on [engine] with [provider] can pick: the model space is the pair's (contract §2.2). DeepSeek Harness
     * takes the runner's ACP catalogue whichever DeepSeek key it spends; a key brings its own table to every engine that runs it —
     * the runner's catalogue of its own endpoint's CLI where it opts in (`modelsFromRuntime`, read under that CLI's engine, never the
     * slug); an engine's own sign-in, and OpenCode's own config, the runner's catalogue of that CLI.
     */
    fun models(engine: String, provider: String): List<JsonObject> {
        if (engine == ProviderEngines.DSH) return catalogRows(ProviderEngines.DSH).orEmpty()
        // Cursor CLI's catalogue on its own sign-in and on a Cursor key alike (contract §10). Until a runner reports one, the one choice
        // that is true is naming no model, which a session runs as Cursor's own Auto.
        if (engine == ProviderEngines.CURSOR) return catalogRows(ProviderEngines.CURSOR)?.takeIf { it.isNotEmpty() } ?: listOf(CURSOR_AUTO_FALLBACK)
        val row = row(provider)
        if (row != null) {
            val live = if (row.flag("modelsFromRuntime") == true && row.text("runtime") != ProviderEngines.DSH)
                offeredOf(row, catalogRows(ProviderEngines.nativeEngine(row.text("runtime")))) else null
            return live ?: row.objects("models")
        }
        return catalogRows(engine).orEmpty()
    }

    /** The models a Codex pool's ChatGPT accounts' plans allow (`offeredModels` on GET /providers/pools, carried onto its row by
     * [ProviderEngines.poolRow]), or null when the server names none and the whole catalogue is offered (web `offeredOf`). */
    private fun offeredModels(row: JsonObject): List<String>? = (row["offeredModels"] as? JsonArray)?.let { row.strings("offeredModels") }

    /** [live] kept to what [row] offers; a catalogue none of whose models it offers is none, and the row's own list follows. */
    private fun offeredOf(row: JsonObject, live: List<JsonObject>?): List<JsonObject>? {
        val offered = offeredModels(row) ?: return live
        return live?.filter { it.text("value") in offered }?.takeIf { it.isNotEmpty() }
    }

    /** The model a session on [engine] with [provider] runs when nothing names one — the same pair-wise space as [models]; "" lets
     * the runtime pick (OpenCode always, DeepSeek Harness until a runner reports its catalogue). */
    fun defaultModel(engine: String, provider: String): String {
        val defaults = runner["runtimeDefaultModels"] as? JsonObject
        fun reported(engine: String) = defaults?.text(engine)?.takeIf { it.isNotEmpty() }
        val first = models(engine, provider).firstOrNull()?.text("value")
        val row = row(provider)
        return when {
            engine == ProviderEngines.DSH -> reported(ProviderEngines.DSH) ?: first
            // Cursor CLI starts a session on Auto (contract §10, §16.3): its catalogue's Auto row where it has one, else none named.
            engine == ProviderEngines.CURSOR -> reported(ProviderEngines.CURSOR)
                ?: models(engine, provider).firstOrNull { it.text("value") == CursorRuntime.AUTO_MODEL }?.text("value") ?: first
            row != null -> if (row.flag("modelsFromRuntime") == true && row.text("runtime") != ProviderEngines.DSH)
                reported(ProviderEngines.nativeEngine(row.text("runtime")))?.takeIf { offeredModels(row)?.contains(it) ?: true } ?: first
                else row.text("defaultModel")?.takeIf { it.isNotEmpty() } ?: first
            engine == ProviderEngines.OPENCODE -> reported(ProviderEngines.OPENCODE)
            engine == ProviderEngines.GROK -> reported(ProviderEngines.GROK) ?: first ?: "default"
            else -> reported(engine) ?: first
        }.orEmpty()
    }

    /** The [workspace]'s `lastModel` — the model of the session a person last opened there — when a draft on [engine] with [provider]
     * runs on its `lastEngine` and `lastProvider` (never the deprecated `provider` alias), else null (docs/workspace-default-model-design.md;
     * web `newSessionModelFor`). The account-wide model memory is retired: nothing reads or writes it. */
    fun lastModel(engine: String, provider: String, workspace: JsonObject?): String? =
        workspace?.text("lastModel")?.takeIf { workspace.text("lastEngine") == engine && workspace.text("lastProvider") == provider }

    /** That model while the pair still offers it, null once the runtime has retired it (OrbitKit `AgentDefaults.livePin`, web
     * `livePinnedModel`): OpenCode owns its own selection, a key's own list is a document rather than a live probe, a catalogue not
     * reported retires nothing, and an id the runtime names as its default is current by definition. Judged against the catalogue of
     * the CLI that runs it — DeepSeek Harness's own, whichever key it spends. */
    fun liveLastModel(engine: String, provider: String, workspace: JsonObject?): String? {
        val model = lastModel(engine, provider, workspace) ?: return null
        if (engine == ProviderEngines.OPENCODE || (engine == ProviderEngines.PI && row(provider) == null)) return model
        val row = row(provider)
        if (model.isEmpty()) return if (row == null && engine == ProviderEngines.ANTIGRAVITY) null else model
        if (engine != ProviderEngines.DSH && row != null && row.flag("modelsFromRuntime") != true) return model
        // A model a Codex pool's accounts' plans no longer allow is not one a draft starts on: the server would refuse it.
        if (row != null && offeredModels(row)?.contains(model) == false) return null
        val judge = if (engine == ProviderEngines.DSH) engine else row?.let { ProviderEngines.nativeEngine(it.text("runtime")) } ?: engine
        val offered = catalogRows(judge).orEmpty()
        if (offered.isEmpty() || (runner["runtimeDefaultModels"] as? JsonObject)?.text(judge) == model) return model
        // A Cursor CLI variant (`claude-opus-5-5[context=1m]`) is live while its model is.
        val name = if (judge == ProviderEngines.CURSOR) CursorRuntime.decodeModel(model).model else model
        return model.takeIf { offered.any { it.text("value") == model || it.text("value") == name } }
    }

    /** The model a new session on [engine] with [provider] starts on (web `newSessionModelFor`): the [workspace]'s `lastModel` on its
     * own engine and credential while still offered, else the pair's runner or key default. */
    fun newSessionModel(engine: String, provider: String, workspace: JsonObject?): String =
        liveLastModel(engine, provider, workspace) ?: defaultModel(engine, provider)

    /** A credential by the name a sentence gives it where its engine is not beside it (OrbitKit `SessionProviderChoices.providerName`,
     * web `providerNameOn`): an engine's own sign-in by the engine's CLI, anything else by its own label. */
    fun providerName(engine: String, provider: String): String =
        current(engine, provider).let { if (it.kind == CredentialKind.LOGIN) ProviderEngines.cliName(engine) else it.label }

    /**
     * Where a session — or a draft — on [engine]'s own sign-in stands among the runner's accounts of it (OrbitKit ConsoleModel
     * `sessionAutomatic` and `account(for:)`, web `sessionAutomatic` and `shownAccount`): on Automatic where the workspace leaves the
     * account to Orbit ([EngineAccounts.automaticOffered]) and nobody picked one by hand — a draft's pick, a pick [held] for a
     * session's next turn, a session's own `<engine>AccountPinned`; else on the account it names — that pick, the session's own, the
     * workspace's — and on Default where the runner lists no such account. [detail] is the session's read, or the draft's workspace,
     * with what is held over it.
     *
     * While Default is removed from Orbit nothing runs on it (the server's accountOnRunner): a workspace set to it leaves the account to
     * Orbit, and Default — or an account the runner no longer reports — is Automatic's pick among the accounts that remain, a pin to it
     * included, wherever the workspace's env leaves the account to Orbit.
     */
    fun accountOn(engine: String, detail: JsonObject, held: JsonObject, draft: Boolean): AccountOn {
        val accounts = accounts(engine)
        val workspace = if (draft) detail else detail["workspace"] as? JsonObject
        val env = workspace?.get("env") as? JsonObject
        val pick = held.text("account")
        val remaining = removedDefaultPick(engine, detail.text("model"))?.takeIf { EngineAccounts.envLeavesAccount(engine, env) }
        val offered = EngineAccounts.automaticOffered(engine,
            workspace?.text("${engine}Account")?.takeUnless { remaining != null && it == EngineAccounts.DEFAULT }, env, accounts.size)
        val named = pick?.takeIf { it != EngineAccounts.AUTOMATIC } ?: detail.text("${engine}Account") ?: workspace?.text("${engine}Account")
        val reported = named?.takeIf { id -> accounts.any { it.text("id") == id } }
        val automatic = offered && when {
            remaining != null && reported == null -> true
            pick != null -> pick == EngineAccounts.AUTOMATIC
            // A draft with nothing picked, and an ended session's switch onto the sign-in naming no account, start on Automatic's.
            draft || held.text("provider") == engine -> true
            else -> detail.flag("${engine}AccountPinned") != true
        }
        return AccountOn(automatic, reported ?: remaining ?: EngineAccounts.DEFAULT)
    }

    /** While [engine]'s Default is removed from Orbit (`removedDefault`), Automatic's pick among the accounts that remain (shared
     * accountToStartOn's `defaultRemoved`); null while Default is in use. */
    private fun removedDefaultPick(engine: String, model: String?): String? = health(engine)?.takeIf { RunnerPage.removedDefault(it) != null }?.let {
        EngineAccounts.toStartOn(accounts(engine), EngineAccounts.usage(engine, runner), System.currentTimeMillis(), defaultRemoved = true, model = model)
    }

    /** What the Provider row says the session (or draft) is on (A07-19 (d); OrbitKit `SessionProviderChoices.providerValue`, web
     * `shownProviderValue`): an engine's own sign-in by the account in use — Automatic while Orbit picks it — OpenCode's own
     * configuration as its own sign-in, anything else by its own name. */
    fun providerValue(option: ProviderOption, engine: String, detail: JsonObject, held: JsonObject, draft: Boolean): String = when (option.kind) {
        CredentialKind.OPENCODE, CredentialKind.PI -> EngineCopy.OWN_SIGN_IN_VALUE
        CredentialKind.LOGIN -> {
            val accounts = accounts(engine)
            // No account is offered under a sign-in the runner's Claude region blocks: the row's own name (web parity).
            if (option.id != engine || accounts.size < 2 || option.regionBlocked) option.label
            else accountOn(engine, detail, held, draft).let { on ->
                // Automatic is said where the account rows offer it: a draft's, or a session's on a runner that moves it between them —
                // and every Cursor CLI session's, whose rows are listed whether or not it may still move (D5).
                if (on.automatic && (draft || movesAccounts(engine) || engine == ProviderEngines.CURSOR)) EngineCopy.AUTOMATIC
                else RunnerPage.accountLabel(on.account, accounts)
            }
        }
        else -> option.label
    }

    /** [model]'s row among the pair's models: the value's own, else — a Cursor CLI variant the catalogue doesn't list as it stands
     * (`claude-opus-5-5[context=1m]`) — its model's (shared `runnerCatalogRow`). Another engine's brackets are its own ids. */
    fun modelRow(engine: String, provider: String, model: String?): JsonObject? {
        val rows = models(engine, provider)
        rows.firstOrNull { it.text("value") == model }?.let { return it }
        if (engine != ProviderEngines.CURSOR) return null
        val name = CursorRuntime.decodeModel(model).model
        return rows.firstOrNull { it.text("value") == name }
    }

    /** A model as its row names it, else a Claude id as Claude Code names it, else the id itself; an empty one is the runtime's
     *  own pick. A key with no models configured has none to name, nor one for the runtime to pick ([KeyNoModels]). */
    fun modelLabel(engine: String, provider: String, model: String): String =
        if (KeyNoModels.shown(engine, provider, this) != null) KeyNoModels.CONFIGURED
        else modelRow(engine, provider, model)?.let { it.text("label") ?: model }
            // Cursor CLI's Auto, which its catalogue names `default` and no model named runs too.
            ?: if (CursorRuntime.onAuto(engine, model)) CursorRuntime.AUTO
            else if (engine == ProviderEngines.CLAUDE && model.isNotEmpty()) ProviderEngines.claudeModelName(model)
            else model.ifEmpty {
                if (engine != ProviderEngines.OPENCODE && engine != ProviderEngines.PI) ENGLISH.t(Sessions.pickerRuntimeDefault)
                else ENGLISH.t(Sessions.pickerManagedBy, mapOf("engine" to ProviderEngines.cliName(engine)))
            }

    /** Whether this runner can start a Cursor CLI session, as the server admits one (web `cursorRunnerState`): null when it can, else why
     * not, most fundamental first — whichever credential it spends, a key as much as its own sign-in. */
    fun cursorBlocker(): String? = CursorRuntime.state(runner).label

    /** Whether this runner can start a DeepSeek Harness session, as the server admits one (web `dshRunnerState`): null when it can,
     * else why not, most fundamental first. A runner that has not reported Harness claims nothing. */
    fun dshBlocker(): String? {
        if ("provider:dsh" !in runner.strings("capabilities")) return ProviderChoices.UPDATE_RUNNER
        val health = health(ProviderEngines.DSH) ?: return null
        if (Regex("^DSH_(PLATFORM|NODE)_UNSUPPORTED").containsMatchIn(health.text("installationError").orEmpty())) return ENGLISH.t(Sessions.pickerCursorNotSupported)
        if (health.flag("installed") != true) return RunnerCopy.NOT_INSTALLED
        if ((health["dsh"] as? JsonObject)?.let { it.flag("versionCompatible") != true } == true) return ENGLISH.t(Sessions.pickerCursorUnsupportedVersion)
        return null
    }

    /**
     * The credentials [engine] can run on, in the Provider menu's order (web `engineProviders`): the engine's own sign-in on the
     * runner — or OpenCode's own configuration — then the account pools that run on it, then every key it runs, as GET /providers
     * returned them. DeepSeek Harness has no sign-in: its credentials are the account's DeepSeek keys, every one of them.
     *
     * Each carries why this runner can't run it — the engine's CLI missing, its sign-in signed out, a pool none of whose accounts can
     * run — and the engine page that fixes it, and stays listed: a hidden row would leave nobody able to tell why it isn't offered.
     * Antigravity's sign-in is the one exception, as on iOS (A07-4): it is offered only for a Google account or a key the server
     * confirms on this machine ([antigravityKey], [antigravityKeyAvailable]). A runner that reports its engines runs nothing on one
     * it leaves out, being older than it; one that has reported none claims nothing, so everything is listed as it is. Harness
     * answers by what the server admits it on ([dshBlocker]). OpenCode, which Orbit installs, is listed whether or not the runner
     * has it (A07-15, iOS 82d7003fc `openCodeMissing`): one that reports its engines without it installed says "Not installed", and
     * the keys OpenCode would spend wait with it.
     */
    fun credentials(engine: String, antigravityKey: Boolean = false): List<ProviderOption> {
        val health = health(engine)
        val reported = runner["engines"] is JsonArray
        // Cursor CLI always has its own sign-in to list: a runner that can't run it lists it with why (web `engineProviders`).
        if (reported && health == null && engine != ProviderEngines.DSH && engine != ProviderEngines.OPENCODE && engine != ProviderEngines.CURSOR) return emptyList()
        // What a credential that brings its own key needs from this runner: the engine's CLI — Antigravity's on its own terms, a
        // runner too old for it included — and for Harness and Cursor CLI what the server admits them on. An engine page fixes the rest.
        val carried = when (engine) {
            ProviderEngines.DSH -> dshBlocker()
            ProviderEngines.CURSOR -> cursorBlocker()
            ProviderEngines.ANTIGRAVITY -> ProviderChoices.antigravityBlocker(runner["antigravity"] as? JsonObject, health)
            ProviderEngines.OPENCODE -> if (reported && health?.flag("installed") != true) RunnerCopy.NOT_INSTALLED else null
            else -> if (health?.flag("installed") == false) RunnerCopy.NOT_INSTALLED else null
        }
        val fix = engine.takeIf { carried != null && it != ProviderEngines.DSH }
        val own = buildList {
            if (runner.flag("teamShared") == true) {
                // An engine request leaves team key selection and missing-key holds to the server.
                add(ProviderOption(engine, EngineCopy.AUTOMATIC, CredentialKind.TEAM, models(engine, engine), carried, fixEngine = fix))
                return@buildList
            }
            if (engine in ProviderEngines.LOGIN_ENGINES) signIn(engine, antigravityKey)?.let(::add)
            if (engine == ProviderEngines.OPENCODE) add(ProviderOption(ProviderEngines.OPENCODE,
                EngineCopy.OPENCODE_OWN, CredentialKind.OPENCODE, models(engine, ProviderEngines.OPENCODE), carried, EngineCopy.OPENCODE_OWN_DETAIL, fix))
            // Pi's own ~/.pi/agent with no credential (`piNoKey`) can't run, though the keys Pi spends can: the row alone says so, and
            // its fix is Pi's page on the runner, which says the same (web `piOwnChoice`).
            if (engine == ProviderEngines.PI) {
                val keyless = carried == null && health?.flag("piNoKey") == true
                add(ProviderOption(ProviderEngines.PI, EngineCopy.PI_OWN, CredentialKind.PI, models(engine, ProviderEngines.PI),
                    carried ?: EngineCopy.PI_NO_KEY.takeIf { keyless }, EngineCopy.PI_OWN_DETAIL, fix ?: engine.takeIf { keyless }))
            }
        }
        val runs = providers.filter { row ->
            val slug = row.text("slug") ?: return@filter false
            slug !in ProviderEngines.LOGIN_ENGINES && slug != ProviderEngines.OPENCODE && slug != ProviderEngines.PI && engine in providerEngines(slug)
        }
        fun option(row: JsonObject, kind: CredentialKind): ProviderOption {
            // A pool by the engine it runs on, a key by its preset: GET /providers leaves a key's endpoint out.
            val region = regionBlocked(engine, if (kind == CredentialKind.POOL) ClaudeRegion.Credential.Pool(row.text("runtime") ?: engine)
                else ClaudeRegion.Credential.Key(row.text("presetSlug")))
            return ProviderOption(row.text("slug")!!, row.text("label") ?: row.text("slug")!!, kind, models(engine, row.text("slug")!!),
                if (region) ClaudeRegionCopy.CLAUDE_REGION_NOT_SUPPORTED else carried ?: row.text("unavailable"),
                fixEngine = if (region) engine else fix, regionBlocked = region,
                notice = EngineCopy.CODEX_POOL_ON_CLAUDE_NOTICE.takeIf {
                    kind == CredentialKind.POOL && engine == ProviderEngines.CLAUDE && row.text("runtime") == ProviderEngines.CODEX
                }, noModels = kind == CredentialKind.KEY && KeyNoModels.applies(row))
        }
        return own + runs.filter(::isPool).map { option(it, CredentialKind.POOL) } + runs.filterNot(::isPool).map { option(it, CredentialKind.KEY) }
    }

    /**
     * An engine's own sign-in on this runner, with why it can't take a session and the engine page that fixes that: missing
     * outranks signed out. Antigravity's (OrbitKit `SessionProviderChoices`, A07-4) runs on a Google account or a key the server
     * confirms, and says which; a runner too old for it says "Update runner". Without either it is not offered, unless [always]:
     * it is the session's own.
     */
    private fun signIn(engine: String, antigravityKey: Boolean, always: Boolean = false): ProviderOption? {
        val health = health(engine)
        if (engine == ProviderEngines.ANTIGRAVITY) {
            val state = runner["antigravity"] as? JsonObject
            val google = state?.text("authSource") == "google"
            if (!always && !antigravityKey && !google) return null
            // A Google sign-in, unless that has lapsed where a key still runs it.
            val googleAccount = google && !(antigravityKey && state?.flag("envKeyAvailable") == false)
            val blocker = ProviderChoices.antigravityBlocker(state, health, login = !antigravityKey || googleAccount)
            return ProviderOption(engine, signInLabel(engine), CredentialKind.LOGIN, models(engine, engine), blocker,
                if (googleAccount) ENGLISH.t(Sessions.pickerGoogleAccount) else AccountCopy.ENV_KEY, engine.takeIf { blocker != null })
        }
        val signedOut = health?.text("auth") == "no" && health.objects("accounts").none { it.text("auth") == "yes" }
        // Claude Code's own sign-in on a runner its Claude region blocks: the reason no install or sign-in here changes.
        val region = regionBlocked(engine, ClaudeRegion.Credential.Login(engine))
        // Cursor CLI's runner has to run the pinned build first (web `cursorBlocker`), then the sign-in is every engine's.
        val blocker = if (region) ClaudeRegionCopy.CLAUDE_REGION_NOT_SUPPORTED else (if (engine == ProviderEngines.CURSOR) cursorBlocker() else null)
            ?: if (health?.flag("installed") == false) RunnerCopy.NOT_INSTALLED else if (signedOut) ProviderChoices.NOT_SIGNED_IN else null
        return ProviderOption(engine, signInLabel(engine), CredentialKind.LOGIN, models(engine, engine), blocker, fixEngine = engine.takeIf { blocker != null },
            regionBlocked = region)
    }

    /** What an engine's own sign-in is called in the menu: the one account the runner reports by its own name, else Default — the
     * account dispatch resolves a session on the sign-in to. */
    private fun signInLabel(engine: String): String {
        val accounts = accounts(engine)
        return if (accounts.size == 1) RunnerPage.accountLabel(accounts.single().text("id").orEmpty(), accounts) else EngineCopy.DEFAULT
    }

    /**
     * The credential to show as current when [engine]'s menu does not list [provider]: a key this account no longer has on offer —
     * turned off, deleted — or not loaded yet, the legacy built-in `dsh` (DeepSeek Harness on a key in its workspace's environment),
     * a sign-in this runner does not report or offer. Each renders what it is rather than silently reading as another credential,
     * and never changes the engine.
     */
    fun current(engine: String, provider: String, antigravityKey: Boolean = false): ProviderOption =
        credentials(engine, antigravityKey).firstOrNull { it.id == provider } ?: when {
            provider == ProviderEngines.OPENCODE -> ProviderOption(provider, EngineCopy.OPENCODE_OWN, CredentialKind.OPENCODE, models(engine, provider),
                detail = EngineCopy.OPENCODE_OWN_DETAIL)
            provider == ProviderEngines.PI -> ProviderOption(provider, EngineCopy.PI_OWN, CredentialKind.PI, models(engine, provider),
                detail = EngineCopy.PI_OWN_DETAIL)
            provider in ProviderEngines.LOGIN_ENGINES -> signIn(provider, antigravityKey, always = true)!!
            provider == ProviderEngines.DSH && row(provider) == null -> ProviderOption(provider, EngineCopy.WORKSPACE_KEY, CredentialKind.KEY,
                models(engine, provider), detail = "ORBIT_DSH_API_KEY")
            else -> (row(provider) ?: own?.firstOrNull { it.text("slug") == provider }).let { row ->
                ProviderOption(provider, row?.text("label") ?: provider, CredentialKind.KEY, models(engine, provider),
                    noModels = row?.let(KeyNoModels::applies) == true)
            }
        }

    /** What became of a session's own key when its engine's menu no longer lists it (board 5 ④): turned off — its page is where it
     * is turned back on — or deleted. Null for anything listed, a sign-in, OpenCode's own config, the legacy built-in `dsh`, and
     * while the account's own keys are unread. */
    fun gone(engine: String, provider: String): String? {
        if (provider in ProviderEngines.LOGIN_ENGINES || provider == ProviderEngines.OPENCODE || provider == ProviderEngines.PI) return null
        if (credentials(engine).any { it.id == provider } || row(provider) != null) return null
        val mine = own ?: return null
        val row = mine.firstOrNull { it.text("slug") == provider }
        if (row != null) return if (row.flag("enabled") == false) EngineCopy.TURNED_OFF else null
        return if (provider == ProviderEngines.DSH) null else EngineCopy.KEY_DELETED
    }

    /**
     * The New Session's engines, in ALL_ENGINES order (Claude Code, Codex, Kimi Code, Antigravity CLI, OpenCode, DeepSeek Harness, Cursor
     * CLI), each with its credentials and the one a pick of it lands on: the first of [preferred] it holds that can run (the draft's pick,
     * then what the workspace last ran), else its own sign-in, else the first credential that can run — never a key with no models,
     * which stays where somebody picked it and is never landed on for them. An engine with nothing to run
     * on here is left out — except DeepSeek Harness on a runner that could run it: with no DeepSeek key yet it offers the connection.
     * Cursor CLI always has its own sign-in to list, so a runner that can't run it lists it greyed with why; and it is listed at all only
     * once a runner of the account knows it (ProviderEngines.androidShowsEngine, over [fleet]).
     */
    fun engines(preferred: List<Pair<String?, String?>> = emptyList(), antigravityKey: Boolean = false): List<EngineOption> =
        ProviderEngines.ALL_ENGINES.filter { ProviderEngines.androidShowsEngine(it, fleet ?: listOf(runner)) }.mapNotNull { engine ->
            val options = credentials(engine, antigravityKey)
            if (options.isEmpty()) {
                return@mapNotNull if (engine == ProviderEngines.DSH && dshBlocker() != ProviderChoices.UPDATE_RUNNER)
                    EngineOption(engine, emptyList(), null, EngineCopy.CONNECT_DEEPSEEK_KEY) else null
            }
            val ready = options.filter { it.unavailable == null }
            val own = { option: ProviderOption ->
                option.kind in setOf(CredentialKind.LOGIN, CredentialKind.OPENCODE, CredentialKind.PI, CredentialKind.TEAM)
            }
            val offered = ready.filterNot { it.noModels }
            val landing = preferred.filter { it.first == engine }.firstNotNullOfOrNull { pick -> ready.firstOrNull { it.id == pick.second } }
                ?: offered.firstOrNull(own) ?: offered.firstOrNull() ?: options.firstOrNull(own) ?: options.first()
            EngineOption(engine, options, landing, landing.unavailable)
        }

    /** SessionProviderChoices.antigravityKeyAvailable: the server's answer for the machine this runs on — the workspace's, by runner
     * (a draft's detail is its workspace) — else the runner's own credential. */
    fun antigravityKeyAvailable(detail: JsonObject): Boolean {
        val workspace = detail["workspace"] as? JsonObject ?: detail.takeIf { "antigravityKeyAvailableByRunner" in it }
            ?: return (runner["antigravity"] as? JsonObject)?.flag("envKeyAvailable") == true
        val byRunner = workspace["antigravityKeyAvailableByRunner"] as? JsonObject ?: return false
        return byRunner.entries.any { (id, available) -> ObjectId.same(id, runner.text("id")) && (available as? JsonPrimitive)?.booleanOrNull == true }
    }
    fun accounts(provider: String) = if (RunnerPage.keepsAccounts(provider))
        runner.objects("engines").firstOrNull { it.text("engine") == provider }?.objects("accounts").orEmpty() else emptyList()
    /** Whether a session here moves to another of the runner's [provider] accounts (EngineAccounts.moveCapability). */
    fun movesAccounts(provider: String) = EngineAccounts.moveCapability(provider) in runner.strings("capabilities")
    /** SessionProviderChoices.accountChoices: the runner's accounts of [provider] as rows, each with its own quota;
     *  one signed out on this runner is not one it can run, so it gets no row. On Antigravity the windows weighed are those a
     *  session on [model] spends ([antigravityModelBuckets]); every one when no model is named. */
    fun accountChoices(provider: String, model: String? = null): List<AccountChoice> {
        val health = runner.objects("engines").firstOrNull { it.text("engine") == provider } ?: return emptyList()
        val accounts = accounts(provider)
        val usage = EngineAccounts.usage(provider, runner)
        return accounts.filter { it.text("auth") != "no" || RunnerPage.runsOnEnvKey(health, it.text("id").orEmpty(), it.text("auth")) }.map { account ->
            val id = account.text("id").orEmpty()
            val label = RunnerPage.accountLabel(id, accounts)
            // Antigravity's Default on the runner's own Gemini key runs, on the key, with no quota of its own: not signed out.
            if (RunnerPage.runsOnEnvKey(health, id, account.text("auth"))) return@map AccountChoice(id, label, AccountCopy.ENV_KEY)
            // A Cursor CLI account is spent once a turn on it met Cursor's limit, which no reading says (web `accountChoices`).
            if (provider == ProviderEngines.CURSOR && account.text("auth") == "yes" &&
                cursorUsageLimit(accountSnapshotReported(usage, id), System.currentTimeMillis()) != null) {
                return@map AccountChoice(id, label, CursorRuntime.SPENT, nearLimit = true)
            }
            val own = if (account.text("auth") == "yes") accountSnapshot(usage, id) else null
            val spends = if (own != null && provider == ProviderEngines.ANTIGRAVITY)
                antigravityModelBuckets(own.objects("buckets"), model).map { it.text("id") }.toSet() else null
            val rows = own?.let(::usageRows).orEmpty().filter { spends == null || it.key in spends }
            // The window closest to its limit; a row that counts what is left has its tightest in the binding one.
            val row = if (rows.any { it.remaining }) own?.let { bindingRow(it, System.currentTimeMillis(), model) } else rows.maxByOrNull { it.percent }
            AccountChoice(id, label, row?.let { quotaText(it, provider) }, (row?.utilization ?: 0.0) >= 90)
        }
    }

    /**
     * The permission modes a session on [engine] can pick for [model] (web `permissionModeSupported`): DeepSeek Harness enforces
     * Default, Auto and Don't Ask alone and the server refuses the rest at admission, so those are not offered; elsewhere Bypass is
     * gone on a root runner. Auto stays a pick on a model that has none ([autoMissing]): it starts in Default there, and the pick
     * applies again on a model that has it (board permission-mode-actual C1). In [MODE_ORDER], the board's and the web's order.
     */
    fun permissions(engine: String, provider: String, model: String): List<String> {
        val modes = MODE_ORDER
        if (engine == ProviderEngines.DSH) return modes.filter { it in ProviderEngines.DSH_PERMISSION_MODES }
        if (engine == ProviderEngines.PI) return modes.filter { it in ProviderEngines.PI_PERMISSION_MODES }
        // Cursor CLI keeps every mode but Default, which can't ask before an edit (the owner's choice D6; the server refuses it). Auto is
        // the runner's own review of each request, on any model; Bypass goes on a root runner, as everywhere.
        if (engine == ProviderEngines.CURSOR) return modes.filter { it in CursorRuntime.PERMISSION_MODES &&
            !(runner.flag("runsAsRoot") == true && it == "bypassPermissions") }
        return modes.filterNot { mode -> runner.flag("runsAsRoot") == true && mode == "bypassPermissions" }
    }

    /**
     * Whether [model] has no Auto (web `supportsAuto`): a Claude Code sign-in's model the runner says lacks it, or, where the runner
     * has said nothing of it, one that is not among the models known to have it (shared AUTO_CAPABLE_CLAUDE_MODELS). A key or pool on
     * Claude Code owns its model space, which Claude's list cannot speak for; a model named by nobody is not one to say this of.
     */
    fun autoMissing(engine: String, provider: String, model: String): Boolean {
        if (engine != ProviderEngines.CLAUDE || row(provider) != null || model.isBlank()) return false
        val reported = models(engine, provider).firstOrNull { it.text("value") == model }
        return if (reported?.get("permissionModes") is JsonArray) "auto" !in reported.strings("permissionModes")
            else model !in setOf("claude-opus-5-5", "claude-opus-5", "claude-fable-5-2", "claude-fable-5-1", "claude-fable-5",
                "claude-sonnet-5-5", "claude-sonnet-5", "claude-haiku-5-5")
    }

    /** The efforts [model] takes on [engine] with [provider]: its row's levels. A key's declared levels are Claude Code's to honour;
     * under OpenCode the same key's model is OpenCode's to describe, and says none here (contract §2.3). */
    fun efforts(engine: String, provider: String, model: String): List<String> {
        if (engine == ProviderEngines.OPENCODE && row(provider) != null) return emptyList()
        return modelRow(engine, provider, model)?.strings("reasoningLevels").orEmpty()
    }

    /** Whether [model] has a fast lane on [engine] (@orbit/shared `fastModeAvailable`): Claude Code's where its row says so, Codex's
     * priority service tier; no other engine has one. */
    fun fast(engine: String, provider: String, model: String): Boolean {
        val row = models(engine, provider).firstOrNull { it.text("value") == model } ?: return false
        return when (engine) {
            ProviderEngines.CLAUDE -> row.flag("fastMode") == true
            ProviderEngines.CODEX -> row.flag("fastMode") == true || "priority" in row.strings("serviceTiers")
            else -> false
        }
    }
}

/** Cursor CLI's one model while a runner has reported no catalogue: naming none, which runs Auto. */
private val CURSOR_AUTO_FALLBACK = buildJsonObject { put("value", ""); put("label", CursorRuntime.AUTO) }

/** One account's tightest window, compactly: "5h 100%"; an Antigravity bucket by agy's name for it, "gemini-5h 96%" — or, for
 * a row that counts what is left, its bucket and that: "Included 4% left". */
internal fun quotaText(row: UsageRow, provider: String? = null) = when {
    row.remaining -> "${row.groupLabel ?: row.label} ${row.percent}% left"
    provider == "antigravity" -> "${row.groupLabel ?: row.label} ${row.percent}%"
    else -> ProviderPools.quotaReading(row)
}

/** What the re-send behind Retry runs on while this composer holds a pick for the session (RetryIdentityDto): the provider, its
 * engine and the account, and nothing else of what is held, which only a message sent carries. Empty without a provider: the
 * session's own. */
internal fun retryIdentityOf(config: JsonObject) =
    if (config.text("provider") == null) JsonObject(emptyMap()) else JsonObject(config.filterKeys { it in setOf("provider", "engine", "account") })

internal fun terminal(detail: JsonObject) = detail.text("status") in setOf("ENDED", "FAILED", "CANCELLED", "COMPLETED") ||
    detail.text("runStatus") in setOf("ENDED", "FAILED", "CANCELLED", "COMPLETED")

/** OPEN, COMPLETED or TRASH, matching OrbitKit `Session.effectiveLifecycleState`. */
internal fun effectiveLifecycleState(detail: JsonObject): String {
    val explicit = (detail.text("lifecycleState") ?: detail.text("filingState"))?.uppercase()
    return when {
        explicit == "ARCHIVED" -> "COMPLETED"
        explicit == "TRASHED" -> "TRASH"
        explicit in setOf("OPEN", "COMPLETED", "TRASH") -> explicit!!
        detail.text("deletedAt") != null -> "TRASH"
        detail.text("completedAt") != null || detail.text("archivedAt") != null -> "COMPLETED"
        else -> "OPEN"
    }
}

/** The session's capabilities as the composer acts on them (OrbitKit `ManagedRunnerLogic.sendCapabilities`):
 * a managed runner that accepts work lifts a `RUNNER_OFFLINE` refusal because sending wakes it; every other refusal stands. */
internal fun effectiveSendCapabilities(detail: JsonObject, managedAcceptsWork: Boolean): JsonObject? {
    val caps = detail["capabilities"] as? JsonObject ?: return null
    if (!managedAcceptsWork || caps.text("resumeBlockedReason")?.uppercase() != "RUNNER_OFFLINE") return caps
    return JsonObject(caps + mapOf(
        "canSend" to JsonPrimitive(true),
        "canResume" to JsonPrimitive(true),
        "resumeBlockedReason" to JsonNull,
    ))
}

/** Whether a Completed-session composer should explain that sending returns it to Open (OrbitKit `ComposerLogic.showsCompletedResumeNotice`).
 * A missing capability keeps the legacy optimistic presentation; an explicit server denial leaves only the blocked reason visible. */
internal fun showsCompletedResumeNotice(detail: JsonObject, capabilities: JsonObject? = detail["capabilities"] as? JsonObject): Boolean =
    effectiveLifecycleState(detail) == "COMPLETED" && capabilities?.flag("canResume") != false

private fun isReleasedOrTerminal(detail: JsonObject): Boolean =
    SessionFacts.released(detail) ?: (
        detail.text("status") in setOf("SUCCEEDED", "ENDED", "FAILED", "CANCELLED", "COMPLETED") ||
        detail.text("runStatus") in setOf("SUCCEEDED", "ENDED", "FAILED", "CANCELLED", "COMPLETED")
    )

/** User-facing explanation when capabilities prohibit sending (OrbitKit `ComposerLogic.blockedMessage`). */
internal fun composerBlockedMessage(detail: JsonObject, capabilities: JsonObject?, l10n: OrbitL10n = ENGLISH): String? {
    if (capabilities == null || capabilities.flag("canSend") != false || capabilities.flag("canResume") == true) return null
    val reason = capabilities.text("resumeBlockedReason")?.uppercase()
    return if (isReleasedOrTerminal(detail)) {
        resumeBlockedMessage(reason, l10n)
    } else {
        sendBlockedMessage(reason, l10n)
    }
}

/** Detailed explanation for why an existing runner context cannot be resumed (OrbitKit `ComposerLogic.resumeBlockedMessage`). */
private fun resumeBlockedMessage(reason: String?, l10n: OrbitL10n): String = l10n.t(when (reason) {
    "TRASHED" -> Sessions.composerBlockedResumeTrashed
    "ENDING" -> Sessions.composerBlockedResumeEnding
    "NOT_TERMINAL" -> Sessions.composerBlockedResumeActive
    "NOT_STARTED" -> Sessions.composerBlockedResumeNotStarted
    "MISSING_CONTEXT" -> Sessions.composerBlockedResumeNoContext
    "NO_RUNNER" -> Sessions.composerBlockedResumeNoRunner
    "RUNNER_OFFLINE" -> Sessions.composerBlockedResumeOffline
    else -> Sessions.composerBlockedResume
})

/** Send-specific copy for a live session whose capability temporarily says no (OrbitKit `ComposerLogic.sendBlockedMessage`). */
private fun sendBlockedMessage(reason: String?, l10n: OrbitL10n): String = l10n.t(when (reason) {
    "TRASHED" -> Sessions.composerBlockedSendTrashed
    "ENDING" -> Sessions.composerBlockedSendEnding
    "NO_RUNNER" -> Sessions.composerBlockedSendNoRunner
    "RUNNER_OFFLINE" -> Sessions.composerBlockedSendOffline
    else -> Sessions.composerBlockedSend
})

/** Heartbeat-derived denials that can clear without the transcript changing (OrbitKit `ConsoleModel.canRefreshBlockedSend`). */
internal fun canRefreshBlockedSend(capabilities: JsonObject?): Boolean =
    capabilities?.text("resumeBlockedReason")?.uppercase() in setOf("ENDING", "NO_RUNNER", "RUNNER_OFFLINE")

/** The seven run status words this build knows (`RunStatus`). */
private val KNOWN_RUN_STATUSES = setOf("PENDING", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "AWAITING_INPUT", "INTERRUPTED")

internal fun sendEndpoint(detail: JsonObject, l10n: OrbitL10n = ENGLISH): String {
    val caps = detail["capabilities"] as? JsonObject
    if (caps != null) {
        // The server sends canSend AND canResume for a released resumable session, so the release decides first (OrbitKit
        // `ComposerLogic.shouldResume`; web `sessionSendDispositionOf`). An older server sends no `released`: capabilities decide, as before.
        if (SessionFacts.released(detail) == true && caps.flag("canResume") == true && caps.flag("canSend") == true) return "resume"
        if (caps.flag("canSend") == true) return "turns"
        if (caps.flag("canResume") == true) return "resume"
        error(caps.text("resumeBlockedReason") ?: l10n.t(Sessions.composerCannotReceive))
    }
    check(detail.text("lifecycleState") !in setOf("TRASHED", "COMPLETED")) { l10n.t(Sessions.composerRestoreFirst) }
    // The session facts decide when they are sent: a released session is resumed, any other takes a turn in place.
    SessionFacts.released(detail)?.let { return if (it) "resume" else "turns" }
    // A status outside the seven known words, or none at all, is never sent a turn in place: it is offered what an ended session is.
    if (detail.text("status") !in KNOWN_RUN_STATUSES) return "resume"
    check(detail.text("status") in setOf("PENDING", "RUNNING", "AWAITING_INPUT", "ENDED", "FAILED", "CANCELLED")) { l10n.t(Sessions.composerStateUnavailable) }
    return if (terminal(detail)) "resume" else "turns"
}

internal fun SessionState?.canCompose() = this != null && fresh && !accessDenied && snapshot != null

/** Whether the session is offline, disconnected, failed, or showing stale cached/prior state while reconnecting — never true during
 * an ordinary online first load of an uncached or freshly created session, or while [canCompose] holds. */
internal fun SessionState?.showsReconnectNotice(): Boolean {
    if (this == null || accessDenied || canCompose()) return false
    return connection == ConnectionState.STOPPED || connection == ConnectionState.BACKOFF ||
        error != null || seededFromCache || snapshotReads > 0
}

/** The decision behind a task run whose model smart selection picked, while the composer still shows that model (OrbitKit
 * `ComposerLogic.smartRoute`; the session read's `route`): it marks the model chip ✦ and opens its menu on why. A model changed here
 * is this run's own, a session opened by hand has no route, a run on an Agent without smart selection has one that was not applied —
 * and so does every run while the account's switch (`preferences.modelRouting`, on by default) is off: all keep the chip as it was. */
internal fun smartRoute(taskId: String?, route: JsonObject?, model: String, smartSelection: Boolean): JsonObject? {
    if (!smartSelection || taskId.isNullOrEmpty() || route == null || route.flag("applied") != true) return null
    if (route.text("level").isNullOrEmpty() || route.text("model") != model) return null
    return route
}

/** A short paragraph's sentences, each with its full stop — what a phone's menu shows as items of their own (`ComposerLogic.sentences`).
 * A Chinese one ends in "。", with no space after it. */
internal fun sentences(text: String): List<String> = text.split(Regex("(?<=\\.) |(?<=。)")).filter(String::isNotEmpty)

/** An effort as the chip's spoken name says it (OrbitKit `Effort.label`): "Default", "xHigh", else the word capitalised. */
internal fun effortLabel(effort: String?) = when {
    effort.isNullOrEmpty() -> EngineCopy.DEFAULT
    effort == "xhigh" -> "xHigh"
    else -> effort.replaceFirstChar { it.uppercase() }
}

private val PARKED_STATES = setOf("AWAITING_INPUT", "INTERRUPTED", "SUCCEEDED", "ENDED", "CANCELLED")

/**
 * Whether the composer's Stop has something to stop (A07-20; OrbitKit `ComposerLogic.hasSomethingToStop`, iOS 593920cea; web
 * `showStop`'s first clause): a turn is running — the dispatched one, or one the engine started for itself while parked
 * (AWAITING_INPUT with `engineTurnActive`) — or work the session started is still running under a parked turn: a sub-agent, or a
 * background process (web `outlivingSessionWork`). Read off the session's detail, where those are `runningSubagents` and
 * `runningBgShells` (a list row's `runningSubagentCount` and `runningBgCount`); an older server's missing ones count as none.
 */
internal fun hasSomethingToStop(detail: JsonObject): Boolean {
    val state = resolvedRunState(detail) ?: detail.text("runState") ?: detail.text("runStatus") ?: detail.text("status")
    if (state == "RUNNING") return true
    if (state == "AWAITING_INPUT" && detail.flag("engineTurnActive") == true) return true
    val background = (detail["runningBgShells"] as? JsonArray)?.size ?: (detail["runningBgCount"] as? JsonPrimitive)?.intOrNull
    return (WorktreeBarLogic.runningSubagents(detail) ?: 0) > 0 || (background ?: 0) > 0
}

/** The engine's guess at the next message, if the empty box offers it (docs/prompt-suggestions-design.md
 * §4.4; web `offeredPromptSuggestion`, OrbitKit `ComposerLogic.offeredPromptSuggestion`): nothing typed,
 * staged or pending, a conversation that can take a message, no turn in flight — the engine's own
 * included — no card waiting on the reader, not after a run that failed, and not while a message already sent waits for its
 * turn ([heldTurns], `turnsOnTheirWay`): one held for a full runner leaves the session parked and lands no `user` event yet. */
internal fun offeredPromptSuggestion(suggestion: String?, detail: JsonObject, draftEmpty: Boolean, usable: Boolean, heldTurns: Boolean): String? {
    if (suggestion.isNullOrBlank() || !draftEmpty || !usable || heldTurns) return null
    val state = detail.text("runState") ?: detail.text("runStatus") ?: detail.text("status")
    if (state !in PARKED_STATES || detail.flag("engineTurnActive") == true) return null
    val waiting = (detail["pendingApprovals"] as? JsonPrimitive)?.intOrNull ?: 0
    if (waiting > 0 || detail.text("waitingKind") != null) return null
    if (detail.text("lifecycleState").let { it != null && it != "OPEN" }) return null
    val caps = detail["capabilities"] as? JsonObject
    if (caps != null && caps.flag("canSend") != true && caps.flag("canResume") != true) return null
    return suggestion
}
