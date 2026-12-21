package io.orbitd.android.i18n

import android.content.Context
import android.content.res.Configuration
import android.os.LocaleList
import androidx.compose.runtime.compositionLocalOf
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.AccountKey
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.UiLanguagePreference
import io.orbitd.android.core.i18n.matchUiLanguage
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.Locale

val LocalOrbitL10n = compositionLocalOf { OrbitL10n(UiLanguage.EN) }

/** The active account's language is available synchronously, including in a cold background process. */
class OrbitL10nStore(private val context: Context) {
    private val prefs = context.getSharedPreferences("orbit-ui-language", Context.MODE_PRIVATE)
    private var activeKey = prefs.getString("active", null)
    private val mutablePreference = MutableStateFlow(read(activeKey))
    val preference = mutablePreference.asStateFlow()
    private val mutableLanguage = MutableStateFlow(resolve(mutablePreference.value))
    val language = mutableLanguage.asStateFlow()
    val l10n: OrbitL10n get() = OrbitL10n(language.value)

    private fun key(account: AccountKey) = "account:${account.server}|${account.userId}"
    private fun read(key: String?) = UiLanguagePreference.fromStored(key?.let { prefs.getString(it, null) })
    private fun resolve(preference: UiLanguagePreference): UiLanguage {
        val locales = context.resources.configuration.locales
        return UiLanguage.entries.firstOrNull { it.tag == preference.tag }
            ?: matchUiLanguage((0 until locales.size()).map { locales[it].toLanguageTag() })
    }

    @Synchronized
    fun activate(account: AccountKey?) {
        val next = account?.let(::key)
        if (activeKey != next) {
            activeKey = next
            prefs.edit().putString("active", next).apply()
            mutablePreference.value = read(next)
        }
        refreshSystem()
    }

    @Synchronized
    fun update(account: AccountKey, preference: UiLanguagePreference) {
        val key = key(account)
        if (activeKey != key) return
        prefs.edit().putString(key, preference.tag).apply()
        mutablePreference.value = preference
        refreshSystem()
    }

    @Synchronized
    fun refreshSystem() {
        mutableLanguage.value = resolve(mutablePreference.value)
    }

    companion object {
        fun of(context: Context): OrbitL10nStore =
            (context.applicationContext as? OrbitApplication)?.l10nStore ?: OrbitL10nStore(context.applicationContext)

        fun configuration(context: Context, language: UiLanguage): Configuration =
            Configuration(context.resources.configuration).apply {
                setLocales(LocaleList(Locale.forLanguageTag(language.tag)))
            }
    }
}
