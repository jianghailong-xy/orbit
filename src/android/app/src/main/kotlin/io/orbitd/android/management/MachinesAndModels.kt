package io.orbitd.android.management

import io.orbitd.android.composer.CursorRuntime
import io.orbitd.android.composer.ProviderEngines
import io.orbitd.android.core.cards.DshRuntime
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * OrbitKit `MachinesAndModels` and `ProvidersOverview` (iOS 33e0e2e09, 5e75edbde): the Machines & models page — where the account's agents run
 * and whose model quota they spend, the web's /infrastructure on one page, which Runners and Providers became. Top to bottom: what needs
 * a person, the machines, Add Runner, the account pools and the API keys.
 *
 * Needs you, at its top, is iOS's rules (the web drew it too until 2026-10-25), read from the same lists — the machines (GET runners) and
 * the pools, its own and the ones it is in — so nothing new is asked of the server.
 * Pure, so MachinesAndModelsTest pins it to iOS's cases and MachinesAndModelsCopyParityTest its words to the Swift source.
 */
internal object MachinesAndModels {
    private val en = OrbitL10n(UiLanguage.EN)

    // Words
    fun title(l10n: OrbitL10n = en) = l10n.t(Settings.pageMachinesAndModels)
    fun needsYou(l10n: OrbitL10n = en) = l10n.t(Common.needsYou)
    fun machines(l10n: OrbitL10n = en) = l10n.t(Settings.groupMachines)
    fun addMachine(l10n: OrbitL10n = en) = l10n.t(Settings.machinesAddMachine)
    fun machinesDetail(l10n: OrbitL10n = en) = l10n.t(Settings.machinesDetail)
    fun details(l10n: OrbitL10n = en) = l10n.t(Settings.machinesDetails)
    fun manage(l10n: OrbitL10n = en) = l10n.t(Settings.poolManage)
    fun disabled(l10n: OrbitL10n = en) = l10n.t(Settings.providersDisabled)
    fun accountPools(l10n: OrbitL10n = en) = l10n.t(Settings.providersAccountPools)
    fun accountPoolsDetail(l10n: OrbitL10n = en) = l10n.t(Settings.providersAccountPoolsDetail)
    fun apiKeys(l10n: OrbitL10n = en) = l10n.t(Settings.providersApiKeys)
    fun apiKeysDetail(l10n: OrbitL10n = en) = l10n.t(Settings.providersApiKeysDetail)
    fun noKeys(l10n: OrbitL10n = en) = l10n.t(Settings.providersNoKeysYet)
    fun installing(l10n: OrbitL10n = en) = l10n.t(Settings.machinesInstallingEllipsis)
    fun retry(l10n: OrbitL10n = en) = l10n.t(Common.retry)

    /** The page's name: the Settings row that opens it, and its title. */
    val TITLE get() = title()
    val NEEDS_YOU get() = needsYou()
    val MACHINES get() = machines()
    /** Settings' Machines group's last row: the same add-machine flow as the Machines & models page's Add Runner. iOS: MachinesAndModels.addMachine. */
    val ADD_MACHINE get() = addMachine()
    val MACHINES_DETAIL get() = machinesDetail()
    val DETAILS get() = details()
    val MANAGE get() = manage()
    /** A key that is switched off — listed, and nothing runs on it. */
    val DISABLED get() = disabled()
    val ACCOUNT_POOLS get() = accountPools()
    val ACCOUNT_POOLS_DETAIL get() = accountPoolsDetail()
    val API_KEYS get() = apiKeys()
    val API_KEYS_DETAIL get() = apiKeysDetail()
    val NO_KEYS get() = noKeys()
    /** An engine's page, for an engine the machine lacks while its install runs. */
    val INSTALLING get() = installing()
    val RETRY get() = retry()

    fun offlineLine(machine: String, l10n: OrbitL10n = en) = l10n.t(Settings.machinesOfflineLine, mapOf("machine" to machine))
    /** A machine online that nothing can run on: its page's "No coding CLI is signed in", by its name. */
    fun noCliLine(machine: String, l10n: OrbitL10n = en) = l10n.t(Settings.machinesNoCliLine, mapOf("machine" to machine))
    /** "Last seen 1d ago · its subscriptions are unavailable until it’s back". */
    fun offlineDetail(lastHeartbeatAt: String?, nowMs: Long, l10n: OrbitL10n = en): String {
        val seen = lastHeartbeatAt?.let { l10n.t(Settings.machinesLastSeen, mapOf("ago" to RunnerPage.ago(it, nowMs, l10n))) }
            ?: l10n.t(Settings.machinesNeverCheckedIn)
        return l10n.t(Settings.machinesOfflineDetail, mapOf("seen" to seen))
    }
    fun poolLine(pool: String, l10n: OrbitL10n = en) = l10n.t(Settings.machinesPoolLine, mapOf("pool" to pool))

    /** A machine draining for its update with the reader's work waiting on it (board 5's note, D3): "studio-mac is updating — 1 session
     * and 1 message waiting" (OrbitKit `MachinesAndModels.updatingLine`); "HPC is stopping — …" for one that is stopping, not updating
     * (board runner-stopping). */
    fun updatingLine(machine: String, sessions: Int, messages: Int, stopping: Boolean = false, l10n: OrbitL10n = en): String {
        val waiting = when {
            sessions > 0 && messages > 0 -> l10n.t(Settings.machinesWaitingBoth, mapOf(
                "sessions" to l10n.t(Settings.machinesWaitingSessions, mapOf("count" to sessions)),
                "messages" to l10n.t(Settings.machinesWaitingMessages, mapOf("count" to messages)),
            ))
            sessions > 0 -> l10n.t(Settings.machinesWaitingSessions, mapOf("count" to sessions))
            else -> l10n.t(Settings.machinesWaitingMessages, mapOf("count" to messages))
        }
        return l10n.t(if (stopping) Settings.machinesStoppingLine else Settings.machinesUpdatingLine, mapOf(
            "machine" to machine, "waiting" to waiting,
        ))
    }

    /** "Updating to 0.1.254 · it starts no new work until 2 turns finish" (OrbitKit `MachinesAndModels.updatingDetail`). */
    fun updatingDetail(targetVersion: String?, turns: Int, l10n: OrbitL10n = en): String {
        val updating = targetVersion?.let { l10n.t(Settings.machinesUpdatingTo, mapOf("version" to it)) }
            ?: l10n.t(Settings.machinesUpdating)
        if (turns <= 0) return l10n.t(Settings.machinesUpdatingRestarts, mapOf("updating" to updating))
        return l10n.t(Settings.machinesUpdatingTurns, mapOf("updating" to updating, "count" to turns))
    }
    /** "Not taking new work · it stops once 2 turns finish": a machine stopping, not updating (board runner-stopping). */
    fun stoppingDetail(turns: Int, l10n: OrbitL10n = en): String {
        if (turns <= 0) return l10n.t(Settings.machinesStoppingNow)
        return l10n.t(Settings.machinesStoppingTurns, mapOf("count" to turns))
    }
    /** "No account can run · no session can start on it" — the pool's own reason first. */
    fun poolDetail(reason: String, l10n: OrbitL10n = en) = l10n.t(Settings.machinesPoolDetail, mapOf("reason" to reason))
    /** Install, on an engine's page, for an engine its machine lacks: "Install Kimi Code". */
    fun install(engine: String, l10n: OrbitL10n = en) = l10n.t(Settings.machinesInstallEngine, mapOf("engine" to ProviderEngines.cliName(engine)))

    /** "3 machines · 7 / 12 slots busy", over the machines: the slots of those online. Null with none. */
    fun machinesCount(runners: List<JsonObject>, l10n: OrbitL10n = en): String? {
        if (runners.isEmpty()) return null
        val online = runners.filter { it.bool("online") == true }
        val busy = online.sumOf { it.int("activeSessions") ?: 0 }
        val all = online.sumOf { it.int("maxConcurrent") ?: 0 }
        return l10n.t(Settings.machinesSlotsBusy, mapOf("count" to runners.size, "busy" to busy, "all" to all))
    }

    /** SettingsHome.machinesAndModelsValue: "1 needs you" — how many lines Needs you holds; with none, how many of the account's machines
     * can take work right now. */
    fun settingsValue(needsYou: Int, runners: List<JsonObject>, l10n: OrbitL10n = en): String =
        if (needsYou > 0) l10n.t(Common.needsYouCount, mapOf("count" to needsYou)) else settingsRunnersValue(runners, l10n)

    // Needs you

    /** Where a line of Needs you goes: a machine offline is its record, and so is one with no coding CLI signed in, which signs one in;
     * a pool no session can start on is its page — one of the account's own, or one it is in. */
    sealed interface Kind {
        data class Offline(val runnerId: String) : Kind
        data class NoCliSignedIn(val runnerId: String) : Kind
        /** Draining for its update with the reader's work waiting: its record, where Later and Update Now are. */
        data class Updating(val runnerId: String) : Kind
        data class PoolUnavailable(val poolId: String, val own: Boolean) : Kind
    }

    /** One line of what waits on a person (web's NeedsAttention): "ThinkPad is offline", the names it sets in bold, and what it means
     * under it. */
    data class Attention(val kind: Kind, val line: String, val names: List<String>, val detail: String) {
        /** A machine's line rather than a pool's: Settings' Machines page holds these, its Providers page the rest. */
        val isMachine: Boolean get() = kind !is Kind.PoolUnavailable
        val id: String get() = when (kind) {
            is Kind.Offline -> "offline:${kind.runnerId}"
            is Kind.NoCliSignedIn -> "nocli:${kind.runnerId}"
            is Kind.Updating -> "updating:${kind.runnerId}"
            is Kind.PoolUnavailable -> "pool:${kind.poolId}"
        }
    }

    /** What needs a person, a line each: each machine offline, then each machine online that nothing can run on — no coding CLI signed in
     * and no workspace on a key (RunnerPage.noCliSignedIn, which the web's Settings row counts too) — then each pool no session can start
     * on, the ones the account is in before its own, as the page lists them. An engine signed out beside one signed in is no line, as the
     * web's machine card draws it nothing: the machine's own page says so, and signs it in (OrbitKit `MachinesAndModels.attention`).
     * [workspaces] are the account's, each on the machine it names. */
    fun attention(runners: List<JsonObject>, workspaces: List<JsonObject>, memberPools: List<Pool>, ownPools: List<Pool>,
                  nowMs: Long, managedRunnerId: String? = null, l10n: OrbitL10n = en,
                  team: Boolean = false, readerId: String? = null): List<Attention> {
        // The account's managed runner says where it stands by its own row's label (asleep is not offline), never as a machine away.
        val offline = runners.filter { it.bool("online") != true && !ObjectId.same(it.text("id"), managedRunnerId) &&
            // Nor a team's Cloud Machine: its holder's to wake, or nobody's.
            !TeamMachines.isCloudMachine(it) }.map { runner ->
            val machine = RunnerPage.displayName(runner, l10n = l10n)
            Attention(Kind.Offline(runner.text("id")), offlineLine(machine, l10n), listOf(machine), offlineDetail(runner.str("lastHeartbeatAt"), nowMs, l10n))
        }
        val noCli = runners.filter { it.bool("online") == true }.mapNotNull { runner ->
            val inTeam = team || TeamMachines.isCloudMachine(runner)
            if (inTeam && TeamMachines.notTheReaders(runner, readerId)) return@mapNotNull null
            val engines = RunnerPage.noCliSignedIn(runner, RunnerPage.workspacesOnRunner(runner.text("id"), workspaces))
                ?: return@mapNotNull null
            val machine = RunnerPage.displayName(runner, l10n = l10n)
            val names = engines.map { RunnerPage.loginCliName(it) }
            val listed = if (names.size == 1) "${names.single()} is installed here." else "${names.dropLast(1).joinToString(", ")} and ${names.last()} are installed here."
            Attention(Kind.NoCliSignedIn(runner.text("id")),
                if (inTeam) "$machine: you're not signed in here" else noCliLine(machine, l10n), listOf(machine),
                if (inTeam) "${TeamMachines.NOT_SIGNED_IN_DETAIL} $listed" else RunnerPage.noCliSignedInDetail(engines, l10n))
        }
        // Draining for its update while something of the reader's waits on it: GET /runners sends drainWaiting only then (D3).
        val updating = runners.filter { it.bool("online") == true }.mapNotNull { runner ->
            val waiting = runner.obj("drainWaiting") ?: return@mapNotNull null
            val sessions = waiting.int("sessions") ?: 0
            val messages = waiting.int("messages") ?: 0
            if (sessions + messages <= 0) return@mapNotNull null
            val machine = RunnerPage.displayName(runner, l10n = l10n)
            val report = runner.obj("selfUpdate")
            val turns = report?.int("turnsInFlight") ?: runner.list("updateTurns").size
            val stopping = waiting.bool("stopping") == true
            Attention(Kind.Updating(runner.text("id")), updatingLine(machine, sessions, messages, stopping, l10n), listOf(machine),
                if (stopping) stoppingDetail(turns, l10n) else updatingDetail(report?.str("targetVersion"), turns, l10n))
        }
        val unavailable = (memberPools.map { it to false } + ownPools.map { it to true }).mapNotNull { (pool, own) ->
            val reason = pool.unavailable ?: return@mapNotNull null
            Attention(Kind.PoolUnavailable(pool.id, own), poolLine(pool.label, l10n), listOf(pool.label), poolDetail(reason, l10n))
        }
        return offline + noCli + updating + unavailable
    }

    // A key's model

    /** The model a session on this key starts on, by the name the key's own list gives it (web's defaultModelOf): its default, else its
     * first model. */
    fun defaultModel(key: JsonObject): String? {
        val models = key.list("models")
        val model = listOfNotNull(key.str("defaultModel"), models.firstOrNull()?.str("value")).firstOrNull { it.isNotEmpty() } ?: return null
        return models.firstOrNull { it.str("value") == model }?.str("label")?.takeIf { it.isNotEmpty() } ?: model
    }

    /** The model a Cursor CLI session on a Cursor key starts on (web's cursorModelOf): Auto, Cursor's own default, by the name the
     * catalogue of the first machine online that can run it gives it — the models are Cursor CLI's on each machine, whichever key it runs
     * on (docs/cursor-runtime-contract.md §10). Auto it is with none. A key's row and its page say it too (OrbitKit
     * `MachinesAndModels.cursorModel`). */
    fun cursorModel(online: List<JsonObject>): String {
        for (runner in online) {
            if (CursorRuntime.state(runner) != CursorRuntime.RunnerState.READY) continue
            val catalog = runner.obj("modelCatalog")?.list(ProviderEngines.CURSOR).orEmpty().takeIf { it.isNotEmpty() } ?: continue
            val model = runner.obj("runtimeDefaultModels")?.str(ProviderEngines.CURSOR)?.takeIf { it.isNotEmpty() } ?: CursorRuntime.AUTO_MODEL
            return catalog.firstOrNull { it.str("value") == model }?.str("label") ?: catalog[0].str("label") ?: CursorRuntime.AUTO
        }
        return CursorRuntime.AUTO
    }

    // A machine's row

    /** "2 / 4 running" — the slots taken on a machine that is online. */
    fun running(active: Int, max: Int, l10n: OrbitL10n = en) = l10n.t(Settings.machinesRunningSlots, mapOf("active" to active, "max" to max))

    /** A machine's line while something on it needs a person (docs/mocks/machines-list-quiet-attention, A): the slots as [machineLine]
     * gives them, then the first thing in place of the engines' summary — the row colours only those words — and "+1" for the rest.
     * No third line. Null when the list shows nothing for it: no item, or the machine is offline (RunnerPage.listAttentionLine's rule). */
    data class AttentionLine(val lead: String, val attention: String, val more: String?)

    fun attentionLine(runner: JsonObject, items: List<AttentionItem>, l10n: OrbitL10n = en): AttentionLine? {
        if (RunnerPage.listAttentionLine(items, l10n) == null) return null
        val first = items.firstOrNull() ?: return null
        val max = runner.int("maxConcurrent")
        val lead = if (runner.bool("online") == true && max != null && max > 0) running(runner.int("activeSessions") ?: 0, max, l10n) + l10n.t(Settings.runnerLineSeparator) else ""
        return AttentionLine(lead, first.short, if (items.size > 1) "+${items.size - 1}" else null)
    }

    /** A machine's line in the list: how many of its slots are taken while it is online and has a limit, then where its engines stand —
     * never a count of the ones signed out, which the web's card leaves to the machine's own page too. */
    fun machineLine(runner: JsonObject, nowMs: Long, l10n: OrbitL10n = en): String {
        val parts = mutableListOf<String>()
        val max = runner.int("maxConcurrent")
        if (runner.bool("online") == true && max != null && max > 0) parts += running(runner.int("activeSessions") ?: 0, max, l10n)
        if (!TeamMachines.isShared(runner)) parts += summary(runner, nowMs, l10n)
        return parts.joinToString(l10n.t(Settings.runnerLineSeparator))
    }

    /** A machine's engines in a few words (web's folded card, summaryOf): an install or update under way or failed, the engines not
     * keeping current while it is online, else how many of the engines the page lists are signed in. */
    fun summary(runner: JsonObject, nowMs: Long, l10n: OrbitL10n = en): String {
        val relay = runner.obj("install")
        val updating = relay?.str("mode") == "update"
        if (relay?.str("status") == "failed") return l10n.t(if (updating) Settings.machinesUpdateFailed else Settings.machinesInstallFailed)
        if (relay?.str("status") == "pending" || relay?.str("status") == "installing") return l10n.t(if (updating) Settings.machinesUpdatingEllipsis else Settings.machinesInstallingEllipsis)
        val reported = (runner["engines"] as? JsonArray)?.filterIsInstance<JsonObject>() ?: return l10n.t(Settings.machinesEnginesNotReported)
        // Cursor CLI wherever its row can get it signed in, installed or not, as every engine here — not on a runner too old for it or a
        // platform it doesn't run on, whose row has nothing to sign in; nor where no runner shows it at all.
        val cursor = CursorRuntime.state(runner)
        val engines = RunnerPage.loginEngines.filter {
            (it != ProviderEngines.ANTIGRAVITY || runner.obj("antigravity")?.str("googleLogin") == "available") &&
                (it != ProviderEngines.CURSOR || (ProviderEngines.androidShowsEngine(it, listOf(runner)) &&
                    cursor != CursorRuntime.RunnerState.UPDATE_RUNNER && cursor != CursorRuntime.RunnerState.UNSUPPORTED_PLATFORM)) &&
                (it != ProviderEngines.GROK || reported.any { health -> health.str("engine") == ProviderEngines.GROK })
        }
        val shown = reported.filter { it.str("engine") in engines }
        val stale = shown.count { it.bool("installed") == true && RunnerPage.updateNoteOf(it.obj("update"), nowMs,
            dismissed = RunnerPage.engineUpdateDismissedFor(runner, it.str("engine")))?.first == "warn" }
        if (stale > 0 && runner.bool("online") == true) return l10n.t(Settings.machinesEnginesNotUpdating, mapOf("count" to stale))
        val ready = shown.count(::signedIn)
        return if (ready == engines.size) l10n.t(Settings.machinesAllSignedIn) else l10n.t(Settings.machinesSignedInOf, mapOf("ready" to ready, "total" to engines.size))
    }

    /** Signed in, with every account of it too (web's signedIn): Antigravity's Default on the machine's own key runs, so it counts. */
    private fun signedIn(health: JsonObject) = health.bool("installed") == true && health.str("auth") == "yes" &&
        health.list("accounts").all { it.str("auth") == "yes" || RunnerPage.runsOnEnvKey(health, it.text("id"), it.str("auth")) }

    // One engine on one machine

    /** Where one engine's row stands on a machine (web's RowKind). UNKNOWN: the CLI wouldn't say — never drawn as signed in. INSTALLED:
     * installed, before the machine's next check-in says so itself. */
    enum class RowKind { SIGNED_IN, SIGNED_OUT, UNKNOWN, MISSING, INSTALLING, INSTALLED, INSTALL_FAILED }

    /** One engine on one machine as its row reads it (web's engineHealthOf): the runner's own report — for Antigravity with its install
     * and credential taken from the server's answer (`runner.antigravity`) once it has one. */
    fun engineHealth(runner: JsonObject, engine: String): JsonObject? {
        val reported = runner.list("engines").firstOrNull { it.str("engine") == engine }
        val state = runner.obj("antigravity")
        val installed = state?.bool("installed")
        if (engine != ProviderEngines.ANTIGRAVITY || state == null || installed == null) return reported
        return buildJsonObject {
            reported?.forEach { (name, value) -> put(name, value) }
            put("engine", engine)
            put("installed", installed)
            (state.str("version") ?: reported?.str("version"))?.let { put("version", it) }
            put("auth", reported?.str("auth") ?: if (state.bool("envKeyAvailable") == true) "yes" else "unknown")
            (state.str("authSource") ?: reported?.str("authSource"))?.let { put("authSource", it) }
        }
    }

    /** What an engine's row says (web's rowKindOf): an install of it in flight, or one that ended before the machine's probe answered for
     * itself, outranks the probe; then whether it is there and signed in. */
    fun rowKind(health: JsonObject?, install: JsonObject?, engine: String): RowKind {
        if (install != null && install.str("engine") == engine) {
            val status = install.str("status")
            if (status == "pending" || status == "installing") return RowKind.INSTALLING
            if (status == "failed" && health?.bool("installed") != true) return RowKind.INSTALL_FAILED
            if (status == "done" && health?.bool("installed") != true) return RowKind.INSTALLED
        }
        if (health?.bool("installed") != true) return RowKind.MISSING
        return when (health.str("auth")) { "yes" -> RowKind.SIGNED_IN; "no" -> RowKind.SIGNED_OUT; else -> RowKind.UNKNOWN }
    }

    /** Whether an engine's page offers to install it on this machine (web's Install and Retry on its row): one the machine doesn't have,
     * or whose last install failed — Antigravity only on a runner that can run it. */
    fun installable(runner: JsonObject, engine: String): Boolean {
        if (engine == ProviderEngines.ANTIGRAVITY && runner.obj("antigravity")?.bool("supported") == false) return false
        return rowKind(engineHealth(runner, engine), runner.obj("install"), engine).let { it == RowKind.MISSING || it == RowKind.INSTALL_FAILED }
    }

    /** Whether OpenCode's page offers to install it (web's OpenCode row): it signs in per provider, on the machine, so its install is the
     * one press its page has — on a machine that reports it missing, or whose last install of it failed. A runner that never mentions
     * OpenCode gets none, as the web draws it no row. */
    /** Whether an engine the machine lacks has its page to open from the machine's record (web's Install on its row): that page installs
     * it — Install, or Retry after an install that failed — or shows the install running. DeepSeek Harness's page installs its pinned CLI
     * where the machine can run one (OrbitKit `MachinesAndModels.installsFromPage`). */
    fun installsFromPage(runner: JsonObject, engine: String): Boolean {
        if (engine == ProviderEngines.DSH) return DshRuntime.state(runner).installable || runner.obj("install")?.str("engine") == ProviderEngines.DSH
        val health = runner.list("engines").firstOrNull { it.str("engine") == engine }
        if (rowKind(health, runner.obj("install"), engine) == RowKind.INSTALLING) return true
        if (engine == ProviderEngines.OPENCODE) return installsOpenCode(runner)
        return RunnerPage.isLoginEngine(engine) && installable(runner, engine)
    }
    fun installsOpenCode(runner: JsonObject): Boolean {
        val health = runner.list("engines").firstOrNull { it.str("engine") == ProviderEngines.OPENCODE } ?: return false
        return rowKind(health, runner.obj("install"), ProviderEngines.OPENCODE).let { it == RowKind.MISSING || it == RowKind.INSTALL_FAILED }
    }
}
