package io.orbitd.android.i18n

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import io.orbitd.android.core.auth.AccountKey
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.UiLanguagePreference
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = Application::class)
class OrbitL10nStoreTest {
    @Test fun restoresLanguageSynchronouslyAndSeparatesAccounts() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val account = AccountKey("https://one.example", "u1")
        val other = AccountKey("https://one.example", "u2")
        val store = OrbitL10nStore(context)
        store.activate(account)
        store.update(account, UiLanguagePreference.ZH_HANS)
        val reopened = OrbitL10nStore(context)
        assertEquals(UiLanguage.ZH_HANS, reopened.language.value)
        assertEquals("zh-Hans", OrbitL10nStore.configuration(context, reopened.language.value).locales[0].toLanguageTag())
        reopened.activate(other)
        reopened.update(other, UiLanguagePreference.EN)
        assertEquals(UiLanguage.EN, reopened.language.value)
        reopened.activate(account)
        assertEquals(UiLanguage.ZH_HANS, reopened.language.value)
    }
}
