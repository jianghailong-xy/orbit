package io.orbitd.android.management

import io.orbitd.android.composer.ComposerWords
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

private val EN_POOL_L10N = OrbitL10n(UiLanguage.EN)
private fun poolLocale(l10n: OrbitL10n): Locale = Locale.forLanguageTag(l10n.language.tag)

/**
 * The account pools' rules and words, on Machines & models and on each pool's page: a port of OrbitKit ProvidersOverview,
 * ProviderPools, SharedPoolPage, CodexLoginPool, SharedPools (adapter), CodexPoolPage, WhoCanUseIt, SharePool, JustMine,
 * AddPoolKey and CodexSignIn. Pure, so PoolLogicTest pins it to the iOS wording and gates.
 */
internal fun providerObjects(element: JsonElement): List<JsonObject> =
    (element as? JsonArray)?.filterIsInstance<JsonObject>() ?: error("The server returned an unreadable list.")

internal data class PoolStatus(val label: String, val tone: String) // success · brand · warning · danger · neutral

internal data class PoolMember(val id: String, val label: String, val state: String, val next: Boolean, val pausedUntil: String?,
                               val resetsAt: String?, val planUsage: JsonObject?, val enabled: Boolean = true,
                               val login: JsonObject? = null, val key: JsonObject? = null)

internal data class Pool(val id: String, val slug: String, val label: String, val engine: String, val members: List<PoolMember>,
                         val unavailable: String?, val resetsAt: String?, val shared: JsonObject? = null,
                         val logins: List<JsonObject>? = null, val login: JsonObject? = null)

private fun paused(until: String?, nowMs: Long) = RunnerPage.isPaused(until, nowMs)
private fun earliest(resets: List<String>) = resets.minByOrNull { isoMs(it) ?: Long.MAX_VALUE }
private fun JsonObject.objects(name: String) = (this[name] as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()

internal object CodexLogins {
    fun notSignedIn(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolNotSignedIn)
    fun signedOutWords(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolStatusSignedOut)
    fun noQuota(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolNoQuotaReported)
    fun signedOutReason(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolSignedOutReason)
    fun signedOutReasonNotYours(contributor: String?, l10n: OrbitL10n = EN_POOL_L10N) =
        l10n.t(Settings.poolSignedOutReasonNotYours, mapOf("name" to (contributor ?: l10n.t(Settings.poolPersonWhoSignedIn))))
    fun signedOutReasonNoRule(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolSignedOutReasonNoRule)
    fun noAccount(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolNoAccountYetYou)
    fun noAccountOwner(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolNoAccountYetOwner)

    val notSignedIn get() = notSignedIn()
    val signedOutWords get() = signedOutWords()
    val noQuota get() = noQuota()
    val signedOutReason get() = signedOutReason()
    val signedOutReasonNoRule get() = signedOutReasonNoRule()
    val noAccount get() = noAccount()
    val noAccountOwner get() = noAccountOwner()

    fun active(login: JsonObject) = login.str("state") == "ACTIVE"
    fun name(login: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) = login.str("email") ?: l10n.t(Settings.codexSignInChatGptAccount)
    fun isLoginPool(pool: Pool) = pool.engine == "codex" && pool.shared?.bool("shared") != true
    fun logins(pool: Pool) = pool.logins ?: listOfNotNull(pool.login)

    /** Spent: a window at 100% not yet past its reset. Null when it isn't spent; `until` may itself be unknown. */
    data class Spent(val until: String?)
    fun spentUntil(login: JsonObject, nowMs: Long): Spent? {
        val rows = login.obj("usage")?.let(::usageRows) ?: return null
        val spent = rows.filter { it.utilization >= 100 }
        if (spent.isEmpty()) return null
        val latest = spent.mapNotNull { row -> row.window.str("resetsAt")?.let { iso -> isoMs(iso)?.let { iso to it } } }.maxByOrNull { it.second }
        if (latest != null && latest.second <= nowMs) return null
        return Spent(latest?.first)
    }
    fun state(login: JsonObject, nowMs: Long) = when {
        !active(login) -> "SIGNED_OUT"
        spentUntil(login, nowMs) == null -> "AVAILABLE"
        else -> "SPENT"
    }
    fun line(login: JsonObject, contributor: String? = null): String {
        val plan = login.str("plan")?.takeIf { it.isNotEmpty() }?.replaceFirstChar { it.uppercase() }?.let { "ChatGPT $it" } ?: "ChatGPT"
        return "${contributor?.let { "$it · " }.orEmpty()}$plan · ${login.text("fingerprint")}"
    }
    /** Each window the account reports, as it stands at [nowMs] (currentUsageRows). */
    fun windows(login: JsonObject, nowMs: Long) = login.obj("usage")?.let { currentUsageRows(it, nowMs) }.orEmpty()
    fun resets(row: UsageRow, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = EN_POOL_L10N) =
        row.window.str("resetsAt")?.let { ProviderPools.formatResetTime(it, nowMs, zone, l10n) }?.let { l10n.t(Settings.poolResetsWhen, mapOf("when" to it)) }
    fun showsNext(member: PoolMember, pool: Pool) = member.next && pool.members.size > 1
    fun signOutTitle(login: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolSignOutTitle, mapOf("label" to name(login, l10n)))
    fun signOutNote(pool: Pool, l10n: OrbitL10n = EN_POOL_L10N): String {
        val others = pool.members.size - 1
        if (others <= 0) return l10n.t(Settings.poolSignOutNoteAlone)
        return l10n.t(Settings.poolSignOutNoteOthers, mapOf("pool" to pool.label, "count" to others))
    }
    fun signedOut(login: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolSignedOutToast, mapOf("label" to name(login, l10n)))

    fun member(login: JsonObject, first: Boolean, nowMs: Long, l10n: OrbitL10n = EN_POOL_L10N): PoolMember {
        val state = state(login, nowMs)
        return PoolMember("login:${login.text("fingerprint")}", name(login, l10n), state,
            next = first && state == "AVAILABLE" && !paused(login.str("pausedUntil"), nowMs), pausedUntil = login.str("pausedUntil"),
            resetsAt = if (state == "SPENT") spentUntil(login, nowMs)?.until else null, planUsage = login.obj("usage"), login = login)
    }
}

internal object PoolPage { // SharedPoolPage
    fun allAtCapWords(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolAllAtCap)
    fun allOutOfBudgetWords(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolAllOutOfBudget)
    fun noKeys(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolNoKeysYet)
    fun removeKeyNote(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolRemoveKeyNote)
    fun removePersonNote(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolRemovePersonNote)

    val allAtCapWords get() = allAtCapWords()
    val allOutOfBudgetWords get() = allOutOfBudgetWords()
    val noKeys get() = noKeys()
    val removeKeyNote get() = removeKeyNote()
    val removePersonNote get() = removePersonNote()

    fun people(pool: JsonObject) = pool.objects("people")
    fun keys(pool: JsonObject) = pool.objects("keys")
    fun contributor(key: JsonObject) = key.obj("contributor") ?: JsonObject(emptyMap())
    fun keyLine(key: JsonObject) = "${contributor(key).text("name")} · ${key.text("fingerprint")}"
    fun keyState(key: JsonObject) = when {
        key.str("state") == "INVALID" -> "invalid"
        key.bool("enabled") != true || key.str("state") == "DISABLED" -> "disabled"
        key.str("spentUntil") != null || atCap(key) -> "spent"
        key.bool("running") == true -> "running"
        else -> "available"
    }
    fun status(key: JsonObject, pool: JsonObject, l10n: OrbitL10n = EN_POOL_L10N): PoolStatus = when (keyState(key)) {
        "invalid" -> PoolStatus(l10n.t(Settings.poolStatusInvalid), "danger")
        "disabled" -> PoolStatus(l10n.t(Settings.providersDisabled), "neutral")
        "spent" -> key.str("spentUntil")?.let { until ->
            capReset(until, l10n)?.let { PoolStatus(l10n.t(Settings.poolStatusOutOfBudgetResets, mapOf("when" to it)), "warning") }
                ?: PoolStatus(l10n.t(Settings.poolStatusOutOfBudget), "warning")
        } ?: pool.obj("window")?.str("end")?.let { capReset(it, l10n) }?.let {
            PoolStatus(l10n.t(Settings.poolStatusAtCapResets, mapOf("when" to it)), "warning")
        } ?: PoolStatus(l10n.t(Settings.poolStatusAtCap), "warning")
        "running" -> PoolStatus(l10n.t(Settings.poolStatusRunningNow), "brand")
        else -> PoolStatus(l10n.t(Settings.poolStatusAvailable), "success")
    }
    fun invalidReason(key: JsonObject, pool: JsonObject, l10n: OrbitL10n = EN_POOL_L10N): String? {
        if (key.str("state") != "INVALID") return null
        return if (canReplace(key, pool)) l10n.t(Settings.poolKeyRejectedReplace)
        else l10n.t(Settings.poolKeyRejectedAdmins, mapOf("name" to contributor(key).text("name")))
    }
    fun othersCost(key: JsonObject) = key.obj("usage")?.dbl("othersCostUsd") ?: 0.0
    fun atCap(key: JsonObject): Boolean {
        if (contributor(key).bool("you") == true) return false
        val cap = key.int("shareCap") ?: return false
        return othersCost(key) >= cap
    }
    fun allOutOfBudget(pool: JsonObject): Boolean {
        val stopped = keys(pool).filter { keyState(it) == "spent" }
        return stopped.isNotEmpty() && stopped.all { it.str("spentUntil") != null }
    }
    fun money(key: JsonObject, l10n: OrbitL10n = EN_POOL_L10N): String {
        val spent = String.format(Locale.US, "$%.2f", othersCost(key))
        return key.int("shareCap")?.let { l10n.t(Settings.poolSpentOfCap, mapOf("spent" to spent, "cap" to "$it")) } ?: spent
    }
    fun capPercent(key: JsonObject): Int? {
        val cap = key.int("shareCap") ?: return null
        if (cap <= 0) return 100
        return Math.round(othersCost(key) / cap * 100).toInt().coerceIn(0, 100)
    }
    fun personLine(person: JsonObject, l10n: OrbitL10n = EN_POOL_L10N): String {
        val keys = person.int("keys") ?: 0
        val keysPart = if (keys == 0) l10n.t(Settings.poolNoKey) else l10n.t(Settings.poolCountKeys, mapOf("count" to keys))
        val sessionsPart = l10n.t(Settings.poolCountSessions, mapOf("count" to (person.int("sessions") ?: 0)))
        return "$keysPart · $sessionsPart"
    }
    fun share(person: JsonObject, pool: JsonObject): Int {
        val total = people(pool).sumOf { it.obj("usage")?.dbl("costUsd") ?: 0.0 }
        if (total <= 0) return 0
        return Math.round((person.obj("usage")?.dbl("costUsd") ?: 0.0) / total * 100).toInt().coerceIn(0, 100)
    }
    fun owner(pool: JsonObject) = people(pool).firstOrNull { it.bool("creator") == true }
    fun ownsPool(pool: JsonObject) = people(pool).any { it.bool("you") == true && it.bool("creator") == true }
    /** A team's pool: its people are the team's members and its admins the team's, changed there (docs/team-design.md §6.2). */
    fun team(pool: JsonObject) = pool.bool("team") == true
    /** Who runs a team's pool: its rules, deleting it, and pausing what is in it. */
    fun runsTeamPool(pool: JsonObject) = team(pool) && isAdmin(pool)
    fun hasPeople(pool: JsonObject) = people(pool).size > 1
    fun isAdmin(pool: JsonObject) = pool.str("viewerRole") == "ADMIN"
    fun canAddKey(pool: JsonObject) = isAdmin(pool) || pool.bool("membersCanAdd") == true
    fun canAddAccount(pool: JsonObject) = isAdmin(pool) || pool.bool("membersCanAddAccounts") == true
    fun viewerId(pool: JsonObject) = people(pool).firstOrNull { it.bool("you") == true }?.str("userId")
    fun signedIn(login: JsonObject, pool: JsonObject): Boolean {
        val viewer = viewerId(pool) ?: return false
        val userId = login.str("userId") ?: return false
        return ObjectId.same(viewer, userId)
    }
    fun canSignOut(login: JsonObject, pool: JsonObject) = signedIn(login, pool) || isAdmin(pool)
    /** Who may take it out, and in a team only its admins. */
    fun canPauseAccount(login: JsonObject, pool: JsonObject) = if (team(pool)) runsTeamPool(pool) else canSignOut(login, pool)
    /** The person who signed it in, while the server lets them add an account (codex-login.service assertMayAddAccount:
     *  an admin, or a member while the pool's rule is on). iOS asks only the first (SharedPoolPage.canSignInAgain). */
    fun canSignInAgain(login: JsonObject, pool: JsonObject) = signedIn(login, pool) && canAddAccount(pool)
    fun canRemove(key: JsonObject, pool: JsonObject) = contributor(key).bool("you") == true || isAdmin(pool)
    fun canPauseKey(key: JsonObject, pool: JsonObject) = if (team(pool)) runsTeamPool(pool) else canRemove(key, pool)
    fun canReplace(key: JsonObject, pool: JsonObject) = canRemove(key, pool)
    fun canSwitch(key: JsonObject) = contributor(key).bool("you") == true
    private val avatarPalette = listOf(0xFF3370FF, 0xFF16A34A, 0xFFDB2777, 0xFFEA580C, 0xFF7C3AED, 0xFF0D9488, 0xFFCA8A04, 0xFF475569)
    fun avatarColor(userId: String, pool: JsonObject): Long {
        val at = people(pool).indexOfFirst { ObjectId.same(it.str("userId"), userId) }.takeIf { it >= 0 } ?: people(pool).size
        return avatarPalette[at % avatarPalette.size]
    }
    fun initial(name: String) = name.trim().firstOrNull()?.uppercase() ?: "?"
    /** A month's reset, as a day in UTC: `Nov 1`. */
    fun capReset(iso: String, l10n: OrbitL10n = EN_POOL_L10N): String? = isoMs(iso)?.let {
        val pattern = l10n.t(Settings.poolCapResetDatePattern)
        DateTimeFormatter.ofPattern(pattern, poolLocale(l10n)).withZone(ZoneOffset.UTC).format(Instant.ofEpochMilli(it))
    }
    fun plural(n: Int, one: String, many: String? = null) = "$n ${if (n == 1) one else many ?: "${one}s"}"
    fun listOf(items: List<String>, l10n: OrbitL10n = EN_POOL_L10N): String = when {
        items.size <= 1 -> items.firstOrNull().orEmpty()
        else -> "${items.dropLast(1).joinToString(l10n.t(Settings.poolListSeparator))}${l10n.t(Settings.poolListLastSeparator)}${items.last()}"
    }

    fun keyWindow(key: JsonObject, pool: JsonObject): JsonObject? {
        val percent = capPercent(key) ?: return null
        return buildJsonObject {
            put("provider", "codex")
            put("primary", buildJsonObject {
                put("utilization", percent); pool.obj("window")?.str("end")?.let { put("resetsAt", it) }; put("windowDurationMins", 30 * 24 * 60)
            })
        }
    }
    private fun memberState(state: String) = when (state) { "invalid" -> "REFUSED"; "disabled" -> "DISABLED"; "spent" -> "SPENT"; "running" -> "RUNNING"; else -> "AVAILABLE" }
    fun keyMembers(pool: JsonObject, nowMs: Long): List<PoolMember> {
        val keys = keys(pool).let { all -> if (pool.bool("ownKeyFirst") == true) all.filter { contributor(it).bool("you") == true } + all.filter { contributor(it).bool("you") != true } else all }
        return keys.map { key ->
            val state = keyState(key)
            PoolMember(key.text("id"), key.text("label"), memberState(state), next = key.bool("next") == true && !paused(key.str("pausedUntil"), nowMs),
                pausedUntil = key.str("pausedUntil"), resetsAt = if (state == "spent") key.str("spentUntil") ?: pool.obj("window")?.str("end") else null,
                planUsage = keyWindow(key, pool), enabled = key.bool("enabled") == true, key = key)
        }
    }
}

internal object ProviderPools {
    fun accountsFooter(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolAccountsFooter)
    fun noLimit(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolNoLimit)
    val accountsFooter get() = accountsFooter()
    val noLimit get() = noLimit()

    /** A Codex pool of one's own: each ChatGPT account it holds is one of its members. */
    fun own(json: JsonObject, nowMs: Long, l10n: OrbitL10n = EN_POOL_L10N): Pool {
        val id = json.text("id"); val slug = json.text("slug"); val label = json.str("label") ?: slug
        val engine = json.str("engine") ?: "claude"
        val logins = (json["logins"] as? JsonArray)?.filterIsInstance<JsonObject>()
        val login = json.obj("login")
        if (engine == "codex") {
            val all = logins ?: listOfNotNull(login)
            if (all.isEmpty()) return Pool(id, slug, label, engine, emptyList(), CodexLogins.notSignedIn(l10n), null, logins = logins, login = login)
            val members = all.mapIndexed { index, it -> CodexLogins.member(it, index == 0, nowMs, l10n) }
            return Pool(id, slug, label, engine, members, if (members[0].state == "SIGNED_OUT") CodexLogins.signedOutWords(l10n) else null,
                earliest(members.mapNotNull { it.resetsAt }), logins = logins, login = login)
        }
        val members = json.objects("members").map { member ->
            PoolMember(member.text("id"), member.text("label"), member.str("state") ?: "UNKNOWN", member.bool("next") == true,
                member.str("pausedUntil"), member.str("resetsAt"), member.obj("planUsage"), member.bool("enabled") ?: true)
        }
        return Pool(id, slug, label, engine, members, json.str("unavailable")?.takeIf { it.isNotEmpty() }, json.str("resetsAt"))
    }

    /** SharedPools.asProviderPool: a pool read from GET /providers/shared-pools. */
    fun shared(pool: JsonObject, nowMs: Long, l10n: OrbitL10n = EN_POOL_L10N): Pool {
        val logins = pool.objects("logins")
        val members = logins.map { login ->
            val state = CodexLogins.state(login, nowMs)
            PoolMember("login:${login.text("fingerprint")}", CodexLogins.name(login, l10n), state,
                next = login.bool("next") == true && !paused(login.str("pausedUntil"), nowMs), pausedUntil = login.str("pausedUntil"),
                resetsAt = if (state == "SPENT") CodexLogins.spentUntil(login, nowMs)?.until else null, planUsage = login.obj("usage"), login = login)
        } + PoolPage.keyMembers(pool, nowMs)
        val free = members.any { !paused(it.pausedUntil, nowMs) && it.state in setOf("AVAILABLE", "RUNNING") }
        val revives = logins.any { it.str("state") != "SIGNED_OUT" } || PoolPage.keys(pool).any { it.bool("enabled") == true && it.str("state") == "ACTIVE" }
        val stops = members.filter { it.state == "SPENT" }.mapNotNull { it.resetsAt }
        return Pool(pool.text("id"), pool.text("slug"), pool.text("label"), pool.str("engine") ?: "codex", members,
            when { revives -> null; logins.isNotEmpty() -> CodexLogins.signedOutWords(l10n)
                PoolPage.keys(pool).isEmpty() -> if (pool.bool("shared") == true) l10n.t(Settings.poolNoKeysShort) else CodexLogins.notSignedIn(l10n)
                else -> l10n.t(Settings.poolNoKeyCanRun) },
            if (free || stops.isEmpty()) null else earliest(stops), shared = pool)
    }

    /** SharedPools.ownPoolWithAccess: one's own Codex pool, its people and keys read beside its accounts. */
    fun withAccess(own: Pool, access: JsonObject, nowMs: Long, l10n: OrbitL10n = EN_POOL_L10N): Pool {
        val accounts = own.members
        val anyPaused = accounts.any { paused(it.pausedUntil, nowMs) }
        val serverNext = access.objects("logins").firstOrNull { it.bool("next") == true }
        val nextAccount = if (anyPaused) accounts.firstOrNull { it.login?.str("fingerprint") == serverNext?.str("fingerprint") && !paused(it.pausedUntil, nowMs) }
            else accounts.firstOrNull { it.next } ?: accounts.firstOrNull { it.state == "AVAILABLE" }
        val members = accounts.map { it.copy(next = it.id == nextAccount?.id) } +
            PoolPage.keyMembers(access, nowMs).map { if (nextAccount == null) it else it.copy(next = false) }
        val working = members.any { !paused(it.pausedUntil, nowMs) && it.state in setOf("AVAILABLE", "RUNNING") }
        val stops = members.filter { it.state == "SPENT" }.mapNotNull { it.resetsAt }
        val revives = accounts.any { it.state != "SIGNED_OUT" } || PoolPage.keys(access).any { it.bool("enabled") == true && it.str("state") == "ACTIVE" }
        return own.copy(members = members, shared = access, resetsAt = if (!working && stops.isNotEmpty()) earliest(stops) else null,
            unavailable = when { revives -> null; accounts.isNotEmpty() -> CodexLogins.signedOutWords(l10n)
                PoolPage.keys(access).isNotEmpty() -> l10n.t(Settings.poolNoKeyCanRun); else -> CodexLogins.notSignedIn(l10n) })
    }

    fun runsCodex(pool: Pool) = pool.shared != null || pool.engine == "codex"
    fun readByMember(pool: Pool) = pool.shared?.let { !PoolPage.team(it) && !PoolPage.ownsPool(it) } ?: false
    private fun keysOnly(pool: Pool) = pool.shared != null && pool.members.none { it.login != null }
    fun readyCount(pool: Pool, nowMs: Long) = pool.members.count {
        !paused(it.pausedUntil, nowMs) && it.state in setOf("AVAILABLE", "RUNNING", "NO_QUOTA", "USAGE_UNKNOWN")
    }
    fun memberNoun(pool: Pool, n: Int, l10n: OrbitL10n = EN_POOL_L10N): String {
        if (!readByMember(pool)) return l10n.t(Settings.poolNounAccounts, mapOf("count" to n))
        val accounts = pool.members.any { it.login != null }
        val keys = pool.members.any { it.key != null }
        if (accounts && keys) return l10n.t(Settings.poolNounAccountsAndKeysYouCanRunOn, mapOf("count" to n))
        return l10n.t(if (keys) Settings.poolNounKeysYouCanRunOn else Settings.poolNounAccountsYouCanRunOn, mapOf("count" to n))
    }
    fun availability(pool: Pool, nowMs: Long, l10n: OrbitL10n = EN_POOL_L10N): String {
        val available = readyCount(pool, nowMs)
        val total = pool.members.size
        val args = mapOf("available" to available, "total" to total)
        if (!readByMember(pool)) return l10n.t(Settings.poolAvailableAccounts, args)
        val accounts = pool.members.any { it.login != null }
        val keys = pool.members.any { it.key != null }
        if (accounts && keys) return l10n.t(Settings.poolAvailableAccountsAndKeysYouCanRunOn, args)
        return l10n.t(if (keys) Settings.poolAvailableKeysYouCanRunOn else Settings.poolAvailableAccountsYouCanRunOn, args)
    }

    private fun spentHead(pool: Pool, l10n: OrbitL10n = EN_POOL_L10N): String {
        val shared = pool.shared
        if (!keysOnly(pool) || shared == null) return l10n.t(Settings.poolAllSpent)
        return if (PoolPage.allOutOfBudget(shared)) PoolPage.allOutOfBudgetWords(l10n) else PoolPage.allAtCapWords(l10n)
    }
    fun spentNote(pool: Pool, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = EN_POOL_L10N): String? {
        if (pool.members.any { it.next } || pool.unavailable != null || pool.members.none { it.state == "SPENT" }) return null
        val head = spentHead(pool, l10n)
        val resetsAt = pool.resetsAt ?: return head
        val when_ = if (keysOnly(pool)) PoolPage.capReset(resetsAt, l10n) else formatResetTime(resetsAt, nowMs, zone, l10n)
        return when_?.let { l10n.t(Settings.poolSpentResets, mapOf("head" to head, "when" to it)) } ?: head
    }
    fun headline(pool: Pool, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = EN_POOL_L10N): String {
        pool.members.firstOrNull { it.next && !paused(it.pausedUntil, nowMs) }?.let { next ->
            if (pool.shared?.let(PoolPage::hasPeople) == true) return l10n.t(Settings.poolNextForYou, mapOf("label" to next.label))
            return if (next.login != null && pool.members.size == 1) next.label else l10n.t(Settings.poolNext, mapOf("label" to next.label))
        }
        pool.unavailable?.let { return it }
        val pausedCount = pool.members.count { paused(it.pausedUntil, nowMs) }
        if (pausedCount > 0) return l10n.t(Settings.poolStatusPausedCount, mapOf("count" to pausedCount))
        if (pool.members.any { it.state == "SPENT" }) return spentNote(pool, nowMs, zone, l10n) ?: l10n.t(Settings.poolAllSpent)
        return l10n.t(if (keysOnly(pool)) Settings.poolNoKeyCanRun else Settings.poolNoAccountCanRun)
    }
    fun memberStatus(member: PoolMember, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = EN_POOL_L10N): PoolStatus = when (member.state) {
        "RUNNING" -> PoolStatus(l10n.t(Settings.poolStatusRunningNow), "brand")
        "AVAILABLE" -> PoolStatus(l10n.t(Settings.poolStatusAvailable), "success")
        "SPENT" -> member.resetsAt?.let { formatResetTime(it, nowMs, zone, l10n) }?.let {
            PoolStatus(l10n.t(Settings.poolStatusSpentResets, mapOf("when" to it)), "warning")
        } ?: PoolStatus(l10n.t(Settings.poolStatusSpent), "warning")
        "REFUSED" -> PoolStatus(l10n.t(Settings.poolStatusKeyRefused), "danger")
        "SIGNED_OUT" -> PoolStatus(l10n.t(Settings.poolStatusSignedOut), "danger")
        "USAGE_UNKNOWN" -> PoolStatus(l10n.t(Settings.poolStatusUsageUnreadable), "neutral")
        "DISABLED" -> PoolStatus(l10n.t(Settings.providersDisabled), "neutral")
        else -> PoolStatus(l10n.t(Settings.poolNoQuotaReported), "neutral")
    }
    /** The window that stopped a spent member, else its tightest; one past its reset at [nowMs] reads fresh (currentUsageRows). */
    fun memberQuota(member: PoolMember, nowMs: Long): UsageRow? {
        val rows = member.planUsage?.let { currentUsageRows(it, nowMs) }.orEmpty().ifEmpty { return null }
        if (member.state == "SPENT") rows.firstOrNull { it.utilization >= 100 }?.let { return it }
        return rows.reduce { tightest, row -> if (row.utilization > tightest.utilization) row else tightest }
    }
    fun headGauge(pool: Pool, nowMs: Long, l10n: OrbitL10n = EN_POOL_L10N): PoolStatus? {
        val next = pool.members.firstOrNull { it.next } ?: return null
        val quota = memberQuota(next, nowMs) ?: return PoolStatus(if (next.key != null) noLimit(l10n) else CodexLogins.noQuota(l10n), "neutral")
        return PoolStatus(quotaReading(quota, l10n), if (quota.nearLimit) "warning" else "neutral")
    }
    fun compactWindowLabel(label: String): String {
        var short = if (label.endsWith(" limit")) label.removeSuffix(" limit") else label
        if (short == "5-hour") short = "5h"
        if (short.endsWith(" · all models")) short = short.removeSuffix(" · all models")
        return short.replace(" · ", " ")
    }
    fun quotaReading(row: UsageRow, l10n: OrbitL10n = EN_POOL_L10N): String = ComposerWords(l10n).let { words ->
        "${words.window(compactWindowLabel(row.label))} ${if (row.headline != null) words.reading(row) else "${row.percent}%"}"
    }
    /** `14:30` today, `Thu 14:30` on any other day — even tomorrow's bare time would read as today's. */
    fun formatResetTime(iso: String, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = EN_POOL_L10N): String? {
        val at = isoMs(iso) ?: return null
        val resetsToday = Instant.ofEpochMilli(at).atZone(zone).toLocalDate() ==
            Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate()
        val pattern = if (resetsToday) "HH:mm" else "EEE HH:mm"
        return DateTimeFormatter.ofPattern(pattern, poolLocale(l10n)).withZone(zone).format(Instant.ofEpochMilli(at))
    }

    // ProvidersOverview
    fun poolSummary(pool: Pool, nowMs: Long, l10n: OrbitL10n = EN_POOL_L10N) =
        pool.unavailable ?: l10n.t(Settings.poolAvailableCompact, mapOf("available" to readyCount(pool, nowMs), "total" to pool.members.size))
    fun isShared(pool: Pool) = pool.shared?.let { PoolPage.team(it) || PoolPage.hasPeople(it) } ?: false
    fun codexPoolLine(pool: Pool, nowMs: Long, l10n: OrbitL10n = EN_POOL_L10N): String {
        if (readByMember(pool)) {
            val owner = pool.shared?.let(PoolPage::owner)?.text("name").orEmpty()
            return "${CodexPoolView.whose(owner, l10n)} · ${pool.members.size} ${memberNoun(pool, pool.members.size, l10n)}"
        }
        if (isShared(pool)) return availability(pool, nowMs, l10n)
        return "${CodexPoolView.justMe(l10n)} · ${availability(pool, nowMs, l10n)}"
    }
    fun codexPoolValue(pool: Pool, nowMs: Long, l10n: OrbitL10n = EN_POOL_L10N): PoolStatus? =
        if (readByMember(pool)) null else headGauge(pool, nowMs, l10n) ?: PoolStatus(headline(pool, nowMs, l10n = l10n), "neutral")
}

/** CodexPoolPage: what a Codex pool's page says and offers, for its owner or for one of its people. */
internal class CodexPoolView(val own: Pool?, val access: JsonObject?, nowMs: Long, val peopleUnread: Boolean = false, private val l10n: OrbitL10n = EN_POOL_L10N,
    teamName: String? = null) {
    private val named = teamName ?: "the team"
    val pool: Pool = own?.let { o -> access?.let { ProviderPools.withAccess(o, it, nowMs, l10n) } ?: o }
        ?: access?.let { ProviderPools.shared(it, nowMs, l10n) } ?: error("A Codex pool needs its own row or its access")
    val mine = access?.let(PoolPage::ownsPool) ?: true
    /** A team's pool: every member is in it, and nobody owns it. */
    val team = access?.let(PoolPage::team) ?: false
    /** Whose it is to delete: its owner's, and a team's pool its admins'. */
    val deletes = mine || (access?.let(PoolPage::runsTeamPool) ?: false)
    /** Nobody leaves a team's pool by itself: they are in it as long as they are in the team. */
    val showsExit = deletes || !team
    val people = team || (access?.let(PoolPage::hasPeople) ?: false)
    val logins: List<JsonObject> = own?.let(CodexLogins::logins) ?: access?.objects("logins").orEmpty()
    val accounts: Int? = if (pool.engine == "codex") logins.size else null
    val owner = access?.let(PoolPage::owner)
    /** Null while the people of an own pool could not be read: then it is not called just the owner's. */
    val who: String? = when {
        team -> "Everyone in $named"
        !mine -> whose(owner?.text("name").orEmpty(), l10n)
        access != null && people -> l10n.t(Settings.poolMeAndOthers, mapOf("count" to (PoolPage.people(access).size - 1)))
        peopleUnread -> null
        else -> justMe(l10n)
    }
    fun subtitleRest(nowMs: Long) = (if (mine || team) "" else " · " + l10n.t(Settings.poolCountPeople, mapOf("count" to (access?.let { PoolPage.people(it).size } ?: 0)))) +
        " · ${ProviderPools.availability(pool, nowMs, l10n)}"
    val howSentence = when {
        !mine -> if ((accounts ?: 0) > 0) l10n.t(Settings.poolHowMemberAccountsSentence)
            else if (access?.bool("ownKeyFirst") == true) l10n.t(Settings.poolHowMemberKeysOwnFirstSentence)
            else l10n.t(Settings.poolHowMemberKeysSentence)
        own == null -> l10n.t(Settings.poolHowKeysSentence)
        people -> l10n.t(Settings.poolHowSharedSentence)
        else -> l10n.t(Settings.poolHowJustMeSentence)
    }
    val mayAddAccount = mine || (access?.let(PoolPage::canAddAccount) ?: false)
    val mayAddKey = mine || (access?.let(PoolPage::canAddKey) ?: false)
    /** choose · signIn · key, or null when this viewer can add nothing. */
    val adding: String? = when {
        !mayAddAccount && !mayAddKey -> null
        !mayAddAccount -> "key"
        // Only offered what the server takes (shared-pools.service addKey): iOS still offers a key here (CodexPoolPage.adding).
        !mayAddKey || access == null -> "signIn"
        else -> "choose"
    }
    val addLabel = l10n.t(if (mayAddAccount) Settings.poolAddAccount else Settings.poolAddAKey)
    val accountsCount = if (mine || team) pool.members.size else null
    val tagged = mine && people
    val emptyNote: String? = when {
        pool.members.isNotEmpty() -> null
        team -> "Nothing in it yet. No session can start on this pool until somebody in $named adds an API key or signs in with ChatGPT."
        !CodexLogins.isLoginPool(pool) -> PoolPage.noKeys(l10n)
        mayAddAccount -> CodexLogins.noAccount(l10n)
        else -> CodexLogins.noAccountOwner(l10n)
    }
    val exitLabel = l10n.t(if (deletes) Settings.poolDeletePool else Settings.poolLeavePool)
    /** Why the exit is off, or null. The server keeps an admin in (shared-pools.service leave), and an own pool whose
     *  people were never read cannot say what deleting it takes with it. iOS offers both (CodexPoolPage.exitLabel). */
    val exitBlocked: String? = when {
        !deletes && access?.let(PoolPage::isAdmin) == true -> l10n.t(Settings.poolExitBlockedAdmin)
        mine && peopleUnread -> l10n.t(Settings.poolExitBlockedUnread)
        else -> null
    }
    val exitConfirm = l10n.t(if (deletes) Common.delete else Settings.poolLeave)
    val exitTitle = l10n.t(if (deletes) Settings.poolDeleteTitle else Settings.poolLeaveTitle, mapOf("label" to pool.label))
    val outNote: String = if (team) "Its API keys and ChatGPT sign-ins are deleted from the Orbit server, and nobody in $named can run on it."
        else if (!mine) l10n.t(Settings.poolLeaveNote) else {
        val keys = access?.let(PoolPage::keys).orEmpty()
        val hasLogins = own != null && (logins.isNotEmpty() || keys.isEmpty())
        val hasKeys = own == null || keys.isNotEmpty()
        val oneLogin = logins.size == 1
        when {
            hasLogins && hasKeys && oneLogin -> l10n.t(if (people) Settings.poolDeleteNoteSignInAndKeysShared else Settings.poolDeleteNoteSignInAndKeysAlone)
            hasLogins && hasKeys -> l10n.t(if (people) Settings.poolDeleteNoteSignInsAndKeysShared else Settings.poolDeleteNoteSignInsAndKeysAlone)
            hasLogins && oneLogin -> l10n.t(if (people) Settings.poolDeleteNoteSignInShared else Settings.poolDeleteNoteSignInAlone)
            hasLogins -> l10n.t(if (people) Settings.poolDeleteNoteSignInsShared else Settings.poolDeleteNoteSignInsAlone)
            else -> l10n.t(if (people) Settings.poolDeleteNoteKeysShared else Settings.poolDeleteNoteKeysAlone)
        }
    }
    companion object {
        fun justMe(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolJustMe)
        val justMe get() = justMe()
        fun whose(owner: String, l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolWhose, mapOf("owner" to owner))
        data class Kind(val id: String, val title: String, val lead: String, val bold: String, val rest: String)
        fun kinds(accounts: Int, mine: Boolean, l10n: OrbitL10n = EN_POOL_L10N) = listOf(
            Kind("chatGPT", CodexSignInText.title(l10n),
                l10n.t(if (accounts > 0) Settings.poolKindChatGptAnother else Settings.poolKindChatGptFirst),
                l10n.t(Settings.poolKindChatGptBold),
                l10n.t(if (mine) Settings.poolKindChatGptMineRest else Settings.poolKindChatGptMemberRest)),
            Kind("key", l10n.t(Settings.poolKindKeyTitle), l10n.t(Settings.poolKindKeyLead),
                l10n.t(Settings.poolKindKeyBold), l10n.t(Settings.poolKindKeyRest)))
    }
}

internal data class Fact(val lead: String, val rest: String)

/** WhoCanUseIt, SharePool and JustMine: the people card, the share sheet and making a pool just yours. */
internal class WhoCanUseIt(val pool: JsonObject, val accounts: Int?, private val l10n: OrbitL10n = EN_POOL_L10N, teamName: String? = null) {
    val mine = PoolPage.ownsPool(pool)
    private val team = PoolPage.team(pool)
    /** A team's pool names its people even while there is one. */
    val people = team || PoolPage.hasPeople(pool)
    /** Who a team's pool's people are, and where they change: nothing on the card changes them. */
    val teamNote = if (team) "These are the members of ${teamName ?: "the team"}. People join and leave the pool with the team." else null
    private val added = PoolPage.people(pool).filter { it.bool("creator") != true }
    val count = if (people) PoolPage.people(pool).size else null
    val note = if (!people) null else if (mine || team) l10n.t(Settings.poolShareNote)
        else l10n.t(Settings.poolSetByShareNote, mapOf("owner" to PoolPage.owner(pool)?.text("name").orEmpty()))
    val addsPeople = mine && people
    val showsMode = mine
    val modeHint = if (people) l10n.t(Settings.poolTheySeeNative, mapOf("label" to pool.text("label"))) else l10n.t(Settings.poolNobodyElse)
    val rows = if (people) PoolPage.people(pool) else emptyList()
    data class PersonLine(val runs: String?, val everything: Boolean, val rest: String)
    fun line(person: JsonObject): PersonLine {
        val sessions = l10n.t(Settings.poolCountSessions, mapOf("count" to (person.int("sessions") ?: 0)))
        if (!mine) return PersonLine(null, false, PoolPage.personLine(person, l10n))
        if ((accounts ?: 0) > 0) return PersonLine(l10n.t(Settings.poolRunsOnEverything), true, sessions)
        val keys = (person.int("keys") ?: 0).let { if (it == 0) l10n.t(Settings.poolNoKeyLower) else l10n.t(Settings.poolCountKeys, mapOf("count" to it)) }
        return PersonLine(l10n.t(Settings.poolRunsOnKeys), false, "$keys · $sessions")
    }
    val ran = PoolPage.people(pool).any { (it.obj("usage")?.dbl("costUsd") ?: 0.0) > 0 }
    fun manages(person: JsonObject) = mine && person.bool("creator") != true
    val offersRoles = pool.bool("shared") == true
    val showsRule = (mine && people) || PoolPage.runsTeamPool(pool)
    /** The two rules as this pool says them, title then hint: a team's name its admins and members. */
    val keysRule = if (team) "Members can add their own API keys" to
        "Off: only the team’s admins put keys in. A key a member adds runs everyone’s sessions here, theirs first."
        else ruleTitle(l10n) to ruleHint(l10n)
    val accountsRule = if (team) "Members can add their own ChatGPT accounts" to
        "Off: only the team’s admins sign ChatGPT accounts in. An account a member signs in runs everyone’s sessions here too, and only they can sign it in again."
        else ruleAccountsTitle(l10n) to ruleAccountsHint(l10n)
    val showsFoot = mine && people && (accounts ?: 0) > 0
    val warning: Fact? = if (!mine || !people || PoolPage.keys(pool).isNotEmpty() || (accounts ?: 0) != 0) null else
        Fact(l10n.t(Settings.poolWhoWarnLead, mapOf("names" to PoolPage.listOf(added.map { it.text("name") }, l10n))),
            l10n.t(if (accounts == null) Settings.poolWhoWarnNoKey else Settings.poolWhoWarnNoKeyNoAccount, mapOf("label" to pool.text("label"))))
    companion object {
        const val TEAM_MEMBERS = "Team members"
        fun header(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolWhoCanUseIt)
        fun addPeople(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolAddPeople)
        fun withPeopleLabel(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolMeAndPeople)
        fun ruleTitle(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolRuleKeysTitle)
        fun ruleHint(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolRuleKeysHint)
        fun ruleAccountsTitle(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolRuleAccountsTitle)
        fun ruleAccountsHint(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolRuleAccountsHint)
        fun footLead(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolWhoFootLead)
        fun footRest(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolWhoFootRest)
        fun addAPIKey(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolAddApiKey)

        val header get() = header()
        val addPeople get() = addPeople()
        val withPeopleLabel get() = withPeopleLabel()
        val ruleTitle get() = ruleTitle()
        val ruleHint get() = ruleHint()
        val ruleAccountsTitle get() = ruleAccountsTitle()
        val ruleAccountsHint get() = ruleAccountsHint()
        val footLead get() = footLead()
        val footRest get() = footRest()
        val addAPIKey get() = addAPIKey()
    }
}

internal object SharePool {
    fun title(pool: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolShareTitle, mapOf("label" to pool.text("label")))
    fun emailsLabel(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolEmailsPlaceholder)
    val emailsLabel get() = emailsLabel()
    fun noKey(pool: JsonObject) = PoolPage.keys(pool).isEmpty()
    fun empty(pool: JsonObject, accounts: Int?) = noKey(pool) && (accounts ?: 0) == 0
    fun risk(pool: JsonObject, accounts: Int?, l10n: OrbitL10n = EN_POOL_L10N) = Fact(
        l10n.t(Settings.poolShareRiskLead, mapOf("label" to pool.text("label"))),
        l10n.t(if (accounts == null) Settings.poolShareRiskRest else Settings.poolShareRiskRestWithAccounts))
    fun facts(pool: JsonObject, accounts: Int?, l10n: OrbitL10n = EN_POOL_L10N): List<Fact> {
        val keys = PoolPage.keys(pool).map { it.text("label") }
        val run = when {
            keys.isEmpty() -> Fact(l10n.t(Settings.poolShareFactStartAccountsLead), l10n.t(Settings.poolShareFactStartAccountsWaitRest))
            (accounts ?: 0) > 0 -> Fact(l10n.t(Settings.poolShareFactStartAccountsLead),
                l10n.t(Settings.poolShareFactStartAccountsFallRest, mapOf("keys" to PoolPage.listOf(keys, l10n))))
            else -> Fact(l10n.t(Settings.poolShareFactRunKeysLead),
                l10n.t(Settings.poolShareFactRunKeysRest, mapOf("count" to keys.size, "keys" to PoolPage.listOf(keys, l10n))))
        }
        return buildList {
            add(Fact(l10n.t(Settings.poolShareFactSeeLead, mapOf("label" to pool.text("label"))), l10n.t(Settings.poolShareFactSeeRestNative)))
            add(run)
            if (pool.bool("membersCanAddAccounts") == true) add(Fact(l10n.t(Settings.poolShareFactAddAccountsLead), l10n.t(Settings.poolShareFactAddAccountsRest)))
            add(Fact(l10n.t(Settings.poolShareFactShareLead), l10n.t(Settings.poolShareFactShareRest)))
        }
    }
    fun emails(typed: String): List<String> = typed.split(',', ' ', '\n', '\t').filter { it.isNotBlank() }.distinct()
    fun outcome(pool: JsonObject, missed: List<String>, l10n: OrbitL10n = EN_POOL_L10N) =
        if (missed.isEmpty()) l10n.t(Settings.poolAddedTo, mapOf("label" to pool.text("label")))
        else l10n.t(Settings.poolShareNotAdded, mapOf("missed" to missed.joinToString(", ")))
}

internal object JustMine {
    fun title(pool: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolJustMineTitle, mapOf("label" to pool.text("label")))
    fun confirm(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolJustMineConfirm)
    val confirm get() = confirm()
    fun cost(pool: JsonObject, accounts: Int?, l10n: OrbitL10n = EN_POOL_L10N): String {
        val others = PoolPage.people(pool).filter { it.bool("creator") != true }
        fun keysOf(userId: String?) = PoolPage.keys(pool).filter { ObjectId.same(PoolPage.contributor(it).str("userId"), userId) }.map { it.text("label") }
        val leaving = others.mapNotNull { person -> keysOf(person.str("userId")).takeIf { it.isNotEmpty() }?.let { person to it } }
        val staying = buildList {
            if ((accounts ?: 0) > 0) add(l10n.t(Settings.poolJustMineYourAccounts, mapOf("count" to (accounts ?: 0))))
            PoolPage.owner(pool)?.let { addAll(keysOf(it.str("userId"))) }
        }
        var text = l10n.t(Settings.poolJustMineLose, mapOf("names" to PoolPage.listOf(others.map { it.text("name") }, l10n), "count" to others.size))
        if (leaving.isNotEmpty()) {
            val clauses = leaving.map { (person, keys) ->
                l10n.t(Settings.poolJustMineLeaves, mapOf("keys" to PoolPage.listOf(keys, l10n), "count" to keys.size, "name" to person.text("name")))
            }
            text += " " + l10n.t(Settings.poolJustMineLeavesBecause, mapOf("clauses" to PoolPage.listOf(clauses, l10n)))
        }
        if (staying.isNotEmpty()) {
            val stayCount = if (staying.size > 1 || (accounts ?: 0) > 1) 2 else 1
            text += " " + l10n.t(Settings.poolJustMineStay, mapOf("items" to PoolPage.listOf(staying, l10n), "count" to stayCount))
        }
        return text
    }
}

internal object AddPoolKeyText {
    fun title(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolAddAKey)
    fun consentNext(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolAddKeyConsentNext)
    fun formLead(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolAddKeyFormLead)
    fun doneDetail(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolAddKeyDoneDetail)
    fun risk(l10n: OrbitL10n = EN_POOL_L10N) = Fact(l10n.t(Settings.poolAddKeyRiskLead), l10n.t(Settings.poolAddKeyRiskRest))

    val title get() = title()
    val risk get() = risk()
    val consentNext get() = consentNext()
    val formLead get() = formLead()
    val doneDetail get() = doneDetail()

    fun facts(pool: JsonObject, l10n: OrbitL10n = EN_POOL_L10N): List<Fact> {
        val n = PoolPage.people(pool).size
        return listOf(
            Fact(l10n.t(Settings.poolAddKeyFactEveryoneLead, mapOf("label" to pool.text("label"))),
                l10n.t(Settings.poolAddKeyFactEveryoneRest, mapOf("count" to n))),
            Fact(l10n.t(Settings.poolAddKeyFactServerLead), l10n.t(Settings.poolAddKeyFactServerRest)),
            Fact(l10n.t(Settings.poolAddKeyFactTakeOutLead), l10n.t(Settings.poolAddKeyFactTakeOutRestNative)))
    }
    fun limitHint(pool: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolLimitHint, mapOf("label" to pool.text("label")))
    fun fingerprint(typed: String) = "sk-…" + typed.trim().takeLast(4)
    fun doneTitle(label: String, pool: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) =
        l10n.t(Settings.poolAddKeyDoneTitle, mapOf("label" to label, "pool" to pool.text("label")))
    fun duplicateTitle(pool: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolAddKeyDupTitle, mapOf("pool" to pool.text("label")))
    fun duplicateDetail(name: String?, you: Boolean, l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolAddKeyDupDetail, mapOf(
        "who" to if (you) l10n.t(Settings.poolYouCap) else (name ?: l10n.t(Settings.poolSomeone)),
    ))
    fun replaceTitle(key: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolReplaceKeyTitle, mapOf("label" to key.text("label")))
    fun replaceLead(key: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) =
        l10n.t(Settings.poolReplaceKeyLead, mapOf("fingerprint" to key.text("fingerprint"), "label" to key.text("label")))
    fun replaced(key: JsonObject, pool: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) =
        l10n.t(Settings.poolReplaceKeyDone, mapOf("label" to key.text("label"), "pool" to pool.text("label")))
    fun replaceDuplicate(name: String?, you: Boolean, pool: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.poolReplaceKeyDup, mapOf(
        "pool" to pool.text("label"),
        "who" to if (you) l10n.t(Settings.poolYou) else (name ?: l10n.t(Settings.poolSomeone)),
    ))
    /** POOL_KEY_DUPLICATE carries who added it; anything else is refused in the server's words. */
    fun duplicateBy(error: Throwable): Pair<String?, Boolean>? {
        val api = error as? ApiError ?: return null
        if (api.code != "POOL_KEY_DUPLICATE") return null
        val by = (api.body as? JsonObject)?.obj("addedBy")
        return by?.str("name") to (by?.bool("you") == true)
    }
}

internal object CodexSignInText {
    fun title(l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.codexSignInTitle)
    val title get() = title()
    fun lead(pool: Pool, again: JsonObject?, l10n: OrbitL10n = EN_POOL_L10N): Triple<String, String, String> = when {
        again != null -> Triple(
            l10n.t(Settings.codexSignInLeadAgainPrefix, mapOf("account" to (again.str("email") ?: l10n.t(Settings.codexSignInThisAccount)))),
            pool.label, ".")
        CodexLogins.logins(pool).isNotEmpty() -> Triple(
            l10n.t(Settings.codexSignInLeadAnotherPrefix), pool.label,
            l10n.t(Settings.codexSignInLeadAnotherSuffix, mapOf("count" to CodexLogins.logins(pool).size)))
        else -> Triple(l10n.t(Settings.codexSignInLeadFirstPrefix), pool.label, l10n.t(Settings.codexSignInLeadFirstSuffix))
    }
    fun facts(pool: Pool, mine: Boolean, another: Boolean, l10n: OrbitL10n = EN_POOL_L10N): List<Fact> = if (another) listOf(
        Fact(l10n.t(Settings.codexSignInAnotherEveryoneLead),
            if (mine) l10n.t(Settings.codexSignInAnotherEveryoneMineRest, mapOf("pool" to pool.label))
            else l10n.t(Settings.codexSignInAnotherEveryoneMemberRest)),
        Fact(l10n.t(Settings.codexSignInFactServerLead), l10n.t(Settings.codexSignInAnotherServerRest)),
        Fact(l10n.t(Settings.codexSignInFactSignOutLead), l10n.t(Settings.codexSignInAnotherSignOutRest, mapOf("pool" to pool.label)))) else listOf(
        if (mine) Fact(l10n.t(Settings.codexSignInFactYoursLead), l10n.t(Settings.codexSignInFactYoursRest))
        else Fact(l10n.t(Settings.codexSignInFactEveryoneThisLead), l10n.t(Settings.codexSignInFactEveryoneThisRest)),
        Fact(l10n.t(Settings.codexSignInFactServerLead), l10n.t(Settings.codexSignInFactServerRest)),
        Fact(l10n.t(Settings.codexSignInFactSignOutLead), l10n.t(Settings.codexSignInFactSignOutRest)))
    fun risk(mine: Boolean, another: Boolean, l10n: OrbitL10n = EN_POOL_L10N) = if (another)
        Fact(l10n.t(Settings.codexSignInAnotherRiskLead), l10n.t(Settings.codexSignInAnotherRiskRest))
        else Fact(l10n.t(if (mine) Settings.codexSignInRiskMineLead else Settings.codexSignInRiskMemberLead), l10n.t(Settings.codexSignInRiskRest))
    fun expiry(iso: String, nowMs: Long, l10n: OrbitL10n = EN_POOL_L10N) =
        ProviderPools.formatResetTime(iso, nowMs, l10n = l10n)?.let { l10n.t(Settings.codexSignInExpiry, mapOf("time" to it)) }
    fun doneTitle(account: JsonObject?, pool: Pool, l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.codexSignInDoneTitle, mapOf(
        "account" to (account?.let { CodexLogins.name(it, l10n) } ?: l10n.t(Settings.codexSignInYourChatGptAccount)),
        "pool" to pool.label,
    ))
    fun doneDetail(pool: Pool, logins: Int, l10n: OrbitL10n = EN_POOL_L10N) =
        l10n.t(Settings.codexSignInDoneDetail, mapOf("pool" to pool.label, "count" to logins))
    fun doneRow(account: JsonObject, l10n: OrbitL10n = EN_POOL_L10N) =
        l10n.t(Settings.codexSignInDoneRow, mapOf("line" to CodexLogins.line(account)))
    fun duplicateTitle(pool: Pool, l10n: OrbitL10n = EN_POOL_L10N) = l10n.t(Settings.codexSignInDupTitle, mapOf("pool" to pool.label))
    fun duplicateDetail(email: String?, l10n: OrbitL10n = EN_POOL_L10N) = if (email == null) l10n.t(Settings.codexSignInDupDetailGeneric)
        else l10n.t(Settings.codexSignInDupDetailEmail, mapOf("email" to email))
    fun sentence(reason: String): String {
        val capital = reason.trim().replaceFirstChar { it.uppercase() }
        return if (capital.isEmpty() || capital.last() in ".!?…") capital else "$capital."
    }

    /** One step of the device sign-in: consent, code, done, expired, failed or duplicate. */
    sealed interface Step {
        data object Consent : Step
        data class Code(val url: String, val code: String, val expiresAt: String) : Step
        data class Done(val account: JsonObject?, val logins: Int) : Step
        data object Expired : Step
        data class Failed(val reason: String) : Step
        data class Duplicate(val email: String?) : Step
    }
    fun after(poll: JsonObject, l10n: OrbitL10n = EN_POOL_L10N): Step? = when (poll.str("status")) {
        "PENDING" -> null
        "CONFIRMED" -> Step.Done(poll.obj("account"), ((poll["logins"] as? JsonArray)?.size ?: if (poll.obj("account") != null) 1 else 0))
        "EXPIRED" -> Step.Expired
        "CANCELLED" -> Step.Failed(l10n.t(Settings.codexSignInReasonCancelled))
        "FAILED" -> Step.Failed(poll.str("error") ?: l10n.t(Settings.codexSignInReasonCliStopped))
        else -> poll.obj("account")?.takeIf(CodexLogins::active)?.let { Step.Done(it, (poll["logins"] as? JsonArray)?.size ?: 1) }
            ?: Step.Failed(l10n.t(Settings.codexSignInReasonNoSignIn))
    }
    fun afterPollFailure(error: Throwable, l10n: OrbitL10n = EN_POOL_L10N): Step? {
        val api = error as? ApiError ?: return null
        if (api.code == "POOL_CODEX_ACCOUNT_DUPLICATE") return Step.Duplicate((api.body as? JsonObject)?.str("email"))
        if (api.status == 404) return Step.Failed(l10n.t(Settings.codexSignInReasonPoolGone))
        return null
    }
}
