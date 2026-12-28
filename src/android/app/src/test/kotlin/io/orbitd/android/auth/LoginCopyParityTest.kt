package io.orbitd.android.auth

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Auth
import io.orbitd.android.core.i18n.generated.Common
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The login page and auth error copy share the `auth` / `common` catalog keys with OrbitKit's
 * `LoginFailure.swift` and OrbitApp's `LoginView.swift`, so a change to any key or message fails
 * parity across clients in both `en` and `zh-Hans`.
 */
class LoginCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private val failure = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/LoginFailure.swift").readText()
    private val view = File(root, "src/macos/OrbitApp/Sources/OrbitApp/Views/LoginView.swift").readText()
    private val model = File(root, "src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift").readText()

    private fun swiftKey(prop: String): String =
        Regex("""public static var $prop: String \{ en\.t\(OrbitL10n\.Auth\.(\w+)\) \}""").find(failure)?.groupValues?.get(1)
            ?: throw AssertionError("LoginFailure.swift no longer maps $prop to OrbitL10n.Auth.*")

    @Test fun aFailedPasswordSignInUsesTheSameCatalogKeysAsIos() {
        assertEquals("auth.${swiftKey("rejected")}", AuthMessage.INVALID_CREDENTIALS.catalogKey())
        assertEquals("auth.${swiftKey("tooManyAttempts")}", AuthMessage.TOO_MANY_ATTEMPTS.catalogKey())
        assertEquals("auth.${swiftKey("unreachable")}", AuthMessage.NETWORK.catalogKey())
        assertEquals("auth.${swiftKey("serverError")}", AuthMessage.SERVER.catalogKey())
        assertEquals("auth.${swiftKey("unexpected")}", AuthMessage.UNEXPECTED.catalogKey())
    }

    @Test fun theLoginPageUsesTheSameCatalogKeysAsIosLoginView() {
        assertTrue(model.contains("static let defaultInstance = \"$DEFAULT_INSTANCE\""))
        val sharedAuthKeys = listOf(
            "changeServer" to Auth.changeServer,
            "welcomeBack" to Auth.welcomeBack,
            "signInSubtitle" to Auth.signInSubtitle,
            "email" to Auth.email,
            "emailPlaceholder" to Auth.emailPlaceholder,
            "password" to Auth.password,
            "passwordPlaceholder" to Auth.passwordPlaceholder,
            "showPassword" to Auth.showPassword,
            "hidePassword" to Auth.hidePassword,
            "signInButton" to Auth.signInButton,
            "signingIn" to Auth.signingIn,
            "or" to Auth.or,
            "continueWithGoogle" to Auth.continueWithGoogle,
            "signupGoogleOnly" to Auth.signupGoogleOnly,
            "serverTitle" to Auth.serverTitle,
            "serverAddress" to Auth.serverAddress,
            "serverInvalid" to Auth.serverInvalid,
            "serverHint" to Auth.serverHint,
            "serverReset" to Auth.serverReset,
        )
        for ((swiftName, key) in sharedAuthKeys) {
            assertTrue("LoginView.swift no longer references OrbitL10n.Auth.$swiftName", view.contains("OrbitL10n.Auth.$swiftName"))
            for (language in UiLanguage.entries) {
                val params = if (key == Auth.serverHint || key == Auth.serverReset) mapOf("server" to DEFAULT_INSTANCE) else emptyMap()
                assertTrue(OrbitL10n(language).t(key, params).isNotBlank())
            }
        }
        assertTrue(view.contains("OrbitL10n.Common.cancel"))
        assertTrue(view.contains("OrbitL10n.Common.save"))
        for (language in UiLanguage.entries) {
            assertTrue(OrbitL10n(language).t(Common.cancel).isNotBlank())
            assertTrue(OrbitL10n(language).t(Common.save).isNotBlank())
        }
    }

    /** LoginFailure.refusalKeys: each code the server names, with its `auth.*` catalog key. */
    private fun swiftRefusalKeys(): Map<String, String> {
        val block = failure.substringAfter("public static let refusalKeys: [String: String] = [").substringBefore("\n    ]")
        return Regex("""^\s*"([A-Z_]+)": OrbitL10n\.Auth\.(\w+),$""", RegexOption.MULTILINE).findAll(block)
            .associate { it.groupValues[1] to "auth.${it.groupValues[2]}" }
    }

    @Test fun everyCodeTheServerNamesUsesTheSameCatalogKeyAsIos() {
        val refusals = swiftRefusalKeys()
        assertTrue("LoginFailure.swift's refusalKeys could not be read", refusals.keys.containsAll(listOf("GOOGLE_SIGN_IN_BUSY", "GOOGLE_BAD_REQUEST")))
        for ((code, swiftKey) in refusals) {
            val message = refusalMessage(code) ?: throw AssertionError("Android has no message for $code")
            assertEquals(code, swiftKey, message.catalogKey())
            for (language in UiLanguage.entries) {
                assertTrue("$code empty in $language", OrbitL10n(language).t(message.catalogKey()).isNotBlank())
            }
        }
        assertEquals("auth.${swiftKey("googleFailed")}", AuthMessage.GOOGLE_FAILED.catalogKey())
        assertEquals("auth.${swiftKey("googleCancelled")}", AuthMessage.GOOGLE_CANCELLED.catalogKey())
        assertEquals("auth.${swiftKey("googleStateMismatch")}", AuthMessage.GOOGLE_STATE_MISMATCH.catalogKey())
        assertEquals("auth.${swiftKey("googleTooMany")}", AuthMessage.GOOGLE_RATE_LIMITED.catalogKey())
    }
}
