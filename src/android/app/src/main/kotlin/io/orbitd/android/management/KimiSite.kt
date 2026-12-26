package io.orbitd.android.management

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonObject

/**
 * KimiSite (web KIMI_SITE, RunnerSignIn.tsx): Kimi Code's two sign-in sites. kimi.com and kimi.ai keep separate accounts, and
 * left to itself the CLI signs in on the site its installer came from — so a Kimi sign-in starts by naming the site the account
 * is on, and each step of it says which site it is on. KimiAccountsTest holds the words to the web's.
 */
internal enum class KimiSite(val region: String, val domain: String, private val placeKey: String) {
    MAINLAND_CN("mainland-cn", "kimi.com", Projects.runnerSignInMainlandChina),
    GLOBAL("global", "kimi.ai", Projects.runnerSignInInternational);

    private val domainArg get() = mapOf("domain" to domain)
    val other get() = if (this == GLOBAL) MAINLAND_CN else GLOBAL
    fun place(l10n: OrbitL10n = EN) = l10n.t(placeKey)
    val place get() = place()
    fun openPage(l10n: OrbitL10n = EN) = l10n.t(Projects.runnerSignInOpenDomain, domainArg)
    val openPage get() = openPage()
    /** The device code's one press — copy it, open the page it goes into — naming the site. */
    fun copyCodeAndOpen(l10n: OrbitL10n = EN) = l10n.t(Projects.runnerSignInCopyAndOpen, domainArg)
    val copyCodeAndOpen get() = copyCodeAndOpen()
    fun enterCode(l10n: OrbitL10n = EN) = l10n.t(Projects.runnerSignInKimiYours, domainArg)
    val enterCode get() = enterCode()
    /** The same step on a card adding an account: the account wanted is the new one, on this site. */
    fun enterCodeAdding(l10n: OrbitL10n = EN) = l10n.t(Projects.runnerSignInKimiAdding, domainArg)
    val enterCodeAdding get() = enterCodeAdding()
    fun useInstead(l10n: OrbitL10n = EN) = l10n.t(Projects.runnerSignInUseOther, domainArg)
    val useInstead get() = useInstead()

    companion object {
        private val EN = OrbitL10n(UiLanguage.EN)
        /** What a runner declares when it signs Kimi in on the site a start names (shared KIMI_LOGIN_REGION_V1). One that
         * doesn't runs a bare `kimi login`. */
        const val LOGIN_REGION = "kimi-login-region/v1"
        fun question(l10n: OrbitL10n = EN) = l10n.t(Projects.runnerSignInWhichKimi)
        fun separateAccounts(l10n: OrbitL10n = EN) = l10n.t(Projects.runnerSignInKimiSites)
        fun current(l10n: OrbitL10n = EN) = l10n.t(Sessions.pickerCurrent)
        val QUESTION get() = question()
        val SEPARATE_ACCOUNTS get() = separateAccounts()
        val CURRENT get() = current()

        /** The site a `kimiRegion` names: `mainland-cn` is kimi.com, `global` kimi.ai; null for anything else. */
        fun of(region: String?) = entries.firstOrNull { it.region == region }

        /** The site a device-flow page belongs to, read off the address the CLI printed rather than the site asked for: it is
         * the page the user is about to sign in on. Null for any other host. */
        fun ofUrl(url: String?): KimiSite? {
            val host = url?.let { runCatching { java.net.URI(it).host }.getOrNull() }?.lowercase() ?: return null
            if (host == "kimi.ai" || host.endsWith(".kimi.ai")) return GLOBAL
            if (host == "kimi.com" || host.endsWith(".kimi.com")) return MAINLAND_CN
            return null
        }

        /** Whether [runner] can be told the site. */
        fun choosable(runner: JsonObject) = LOGIN_REGION in runner.strings("capabilities")

        /** What a press on [site] names to [runner]. Both sites can always be pressed: kimi.ai is named always, kimi.com only
         * where the runner can be told a site. One too old to be told signs in where its CLI decides — kimi.com, on an install
         * Orbit made — so kimi.com goes to it unnamed, and the server refuses it kimi.ai in words that say to update it. */
        fun named(site: KimiSite, runner: JsonObject) = site.takeIf { choosable(runner) || it == GLOBAL }

        /** The site a sign-in card marks Current: that of the login it signs in again — the account's own, Default's being the
         * engine's — and none on a card adding an account, which has no login yet (web RunnerSignIn `currentSite`). */
        fun current(runner: JsonObject, account: String?, adding: Boolean): KimiSite? {
            if (adding) return null
            val health = runner.list("engines").firstOrNull { it.str("engine") == "kimi" } ?: return null
            if (account == null || account == EngineAccounts.DEFAULT) return of(health.str("kimiRegion"))
            return of(health.list("accounts").firstOrNull { it.str("id") == account }?.str("kimiRegion"))
        }
    }
}
