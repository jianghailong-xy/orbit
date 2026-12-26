package io.orbitd.android.auth

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.browser.customtabs.CustomTabsService
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasProgressBarRangeInfo
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performCustomAccessibilityActionWithLabel
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.lifecycle.Lifecycle
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.chooseServer
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.GoogleSignIn
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Auth
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.NetworkException
import io.orbitd.android.core.net.ServerAddress
import io.orbitd.android.core.protocol.GoogleExchangeRequest
import io.orbitd.android.core.protocol.Wire
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class)
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class, ExperimentalTestApi::class)
class GoogleSignInFlowTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()

    private val app get() = compose.activity.application as TestOrbitApplication
    private val exchanges get() = synchronized(app.requests) { app.requests.filter { it.api.path == listOf("auth", "google", "exchange") } }
    private fun session() = (compose.activity.application as OrbitApplication).session
    private val l10n = OrbitL10n(UiLanguage.EN)
    private fun sentence(key: String) = l10n.t(key)

    private fun answerMethods(google: Boolean, signup: Boolean = false) {
        app.methods = { ApiResponse(200, """{"password":true,"google":$google,"googleSignup":$signup}""".encodeToByteArray()) }
    }

    /** Picks an instance in the Server dialog and waits for the login page to have asked it what it offers. */
    private fun enterInstance(address: String) {
        compose.waitUntil(60_000) { session().state.value is AuthState.SignedOut }
        compose.chooseServer(address)
        val server = ServerAddress.parse(address)
        compose.waitUntil(60_000) {
            synchronized(app.requests) { app.requests.any { it.api.path == listOf("auth", "methods") && it.server == server } }
        }
        compose.waitForIdle()
    }

    private fun installCustomTabsBrowser(): String {
        val service = ComponentName("org.example.browser", "org.example.browser.CustomTabs")
        val packages = shadowOf(app.packageManager)
        packages.addServiceIfNotPresent(service)
        packages.addIntentFilterForService(service, IntentFilter(CustomTabsService.ACTION_CUSTOM_TABS_CONNECTION))
        return service.packageName
    }

    private fun drainStartedActivities() {
        while (shadowOf(app).nextStartedActivity != null) continue
    }

    /** Continue with Google: answers what the app opened in the browser. */
    private fun continueWithGoogle(): Intent {
        drainStartedActivities()
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Continue with Google").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Continue with Google").performScrollTo().performClick()
        compose.waitForIdle()
        return shadowOf(app).nextStartedActivity
    }

    /** The browser opens orbit://auth/google: the redirect activity hands it to the running MainActivity. */
    private fun deliver(callback: String) {
        drainStartedActivities()
        val redirect = Robolectric.buildActivity(GoogleSignInRedirectActivity::class.java,
            Intent(Intent.ACTION_VIEW, Uri.parse(callback)).addCategory(Intent.CATEGORY_BROWSABLE)).create().get()
        assertTrue(redirect.isFinishing)
        val forwarded = shadowOf(redirect).nextStartedActivity
        assertEquals(ComponentName(app, MainActivity::class.java), forwarded.component)
        assertEquals(callback, forwarded.dataString)
        val flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        assertEquals(flags, forwarded.flags and flags)
        compose.activityRule.scenario.onActivity {
            val launchIntent = it.intent
            InstrumentationRegistry.getInstrumentation().callActivityOnNewIntent(it, forwarded)
            // MainActivity keeps the newest intent; ActivityScenario follows its activity by the launch intent.
            it.intent = launchIntent
        }
        compose.waitForIdle()
    }

    @Test fun theGoogleButtonAndSignupHintFollowTheInstancesSignInMethods() {
        // A server from before Google sign-in answers 404: the password alone, as before.
        enterInstance("https://old.example")
        compose.onNodeWithText("Continue with Google").assertDoesNotExist()
        answerMethods(google = false)
        enterInstance("https://off.example")
        compose.onNodeWithText("Continue with Google").assertDoesNotExist()
        answerMethods(google = true)
        enterInstance("https://on.example")
        compose.onNodeWithText("Continue with Google").assertExists()
        compose.onNodeWithText(sentence(Auth.signupGoogleOnly)).assertDoesNotExist()
        answerMethods(google = true, signup = true)
        enterInstance("https://open.example")
        compose.onNodeWithText("Continue with Google").assertExists()
        compose.onNodeWithText(sentence(Auth.signupGoogleOnly)).assertExists()
        // Another address hides them until its own instance answers; an unreachable one never does.
        app.methods = { throw NetworkException() }
        enterInstance("https://unreachable.example")
        compose.onNodeWithText("Continue with Google").assertDoesNotExist()
        compose.onNodeWithText(sentence(Auth.signupGoogleOnly)).assertDoesNotExist()
        // An address the app would not sign in to is refused by the Server dialog and never asked.
        answerMethods(google = true)
        compose.onNodeWithContentDescription("Orbit").performCustomAccessibilityActionWithLabel("Change server")
        compose.onNodeWithText("Server address").performTextReplacement("ftp://remote.example")
        compose.onNodeWithText("Save").performClick()
        compose.onNodeWithText("Enter a valid server address.").assertExists()
        compose.onNodeWithText("Cancel").performClick()
        compose.mainClock.advanceTimeBy(2_000)
        compose.waitForIdle()
        assertFalse(synchronized(app.requests) { app.requests.any { it.server.value.contains("remote.example") } })
        compose.onNodeWithText("Continue with Google").assertDoesNotExist()
    }

    @Test fun continueWithGoogleOpensStartInACustomTabAndItsTicketSignsIn() {
        val browser = installCustomTabsBrowser()
        answerMethods(google = true)
        enterInstance("https://orbit.example/team")
        val opened = continueWithGoogle()
        assertEquals(Intent.ACTION_VIEW, opened.action)
        assertEquals(browser, opened.`package`)
        assertTrue("a Custom Tab", opened.hasExtra(CustomTabsIntent.EXTRA_SESSION))
        val start = opened.data!!
        assertEquals("https://orbit.example/team/api/auth/google/start", start.buildUpon().clearQuery().build().toString())
        assertEquals("native", start.getQueryParameter("client"))
        val challenge = start.getQueryParameter("code_challenge")!!
        val state = start.getQueryParameter("client_state")!!

        deliver("orbit://auth/google?ticket=fixture-ticket&state=$state")
        compose.waitUntil(60_000) { session().state.value is AuthState.SignedIn }
        // Signed in, the app opens on its directory; the account's email is shown on Settings › Profile.
        compose.onNodeWithContentDescription("Open navigation").performClick()
        compose.onNodeWithTag("drawer:settings").performClick()
        compose.waitUntil(60_000) { compose.onAllNodes(hasText("Profile") and hasClickAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasText("Profile") and hasClickAction()).performScrollTo().performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithText("fixture@example.test").fetchSemanticsNodes().isNotEmpty() }
        val exchange = exchanges.single()
        assertEquals("https://orbit.example/team/", exchange.server.value)
        val sent = Wire.decode(exchange.api.body!!, GoogleExchangeRequest.serializer())
        assertEquals("fixture-ticket", sent.ticket)
        assertEquals("the verifier of the challenge /start was given", challenge, GoogleSignIn.challenge(sent.codeVerifier))
    }

    @Test fun withoutACustomTabsBrowserStartOpensInTheDefaultBrowser() {
        answerMethods(google = true)
        enterInstance("https://orbit.example")
        val opened = continueWithGoogle()
        assertEquals(Intent.ACTION_VIEW, opened.action)
        assertTrue(opened.hasCategory(Intent.CATEGORY_BROWSABLE))
        assertNull(opened.`package`)
        assertFalse(opened.hasExtra(CustomTabsIntent.EXTRA_SESSION))
        assertEquals("/api/auth/google/start", opened.data!!.path)
    }

    @Test fun withNoBrowserAtAllGoogleSignInSaysSoAndKeepsNothing() {
        answerMethods(google = true)
        enterInstance("https://orbit.example")
        shadowOf(app).checkActivities(true)
        compose.onNodeWithText("Continue with Google").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithText(sentence(Auth.errorGoogleUnavailableAndroid)).assertExists()
        // The sign-in that could not open was forgotten: no answer can finish it.
        deliver("orbit://auth/google?ticket=fixture-ticket&state=any")
        compose.onNodeWithText(sentence(Auth.errorGoogleInterrupted)).assertExists()
        assertTrue(exchanges.isEmpty())
    }

    @Test fun eachRefusalInTheCallbackShowsItsOwnSentenceAndNothingIsExchanged() {
        installCustomTabsBrowser()
        answerMethods(google = true)
        enterInstance("https://orbit.example")
        val sentences = mapOf(
            "GOOGLE_NOT_CONFIGURED" to Auth.errorGoogleNotConfigured,
            "GOOGLE_RATE_LIMITED" to Auth.errorGoogleRateLimited,
            "GOOGLE_SIGN_IN_BUSY" to Auth.errorGoogleSignInBusy,
            "GOOGLE_BAD_REQUEST" to Auth.errorGoogleBadRequest,
            "GOOGLE_FLOW_EXPIRED" to Auth.errorGoogleFlowExpired,
            "GOOGLE_CANCELLED" to Auth.errorGoogleCancelled,
            "GOOGLE_EXCHANGE_FAILED" to Auth.errorGoogleExchangeFailed,
            "GOOGLE_EMAIL_UNVERIFIED" to Auth.errorGoogleEmailUnverified,
            "SOMETHING_NEW" to Auth.errorGoogleFailed,
        )
        for ((code, sentence) in sentences) {
            val state = continueWithGoogle().data!!.getQueryParameter("client_state")
            deliver("orbit://auth/google?error=$code&state=$state")
            compose.onNodeWithText(sentence(sentence)).assertExists()
            assertTrue(code, session().state.value is AuthState.SignedOut)
        }
        assertTrue(exchanges.isEmpty())
    }

    @Test fun aRefusedExchangeShowsTheRefusalAndSignsNobodyIn() {
        installCustomTabsBrowser()
        answerMethods(google = true)
        enterInstance("https://orbit.example")
        val refusals = listOf(
            ApiResponse(403, """{"code":"GOOGLE_EMAIL_NOT_AUTHORITATIVE","message":"refused"}""".encodeToByteArray())
                to Auth.errorGoogleEmailNotAuthoritative,
            ApiResponse(403, """{"code":"GOOGLE_ACCOUNT_NOT_FOUND","message":"refused"}""".encodeToByteArray())
                to Auth.errorGoogleAccountNotFound,
            ApiResponse(403, """{"code":"ACCOUNT_DISABLED","message":"refused"}""".encodeToByteArray())
                to Auth.errorAccountDisabled,
            ApiResponse(400, """{"code":"GOOGLE_FLOW_MISMATCH","message":"refused"}""".encodeToByteArray())
                to Auth.errorGoogleFlowMismatch,
            ApiResponse(429, """{"statusCode":429,"message":"slow down"}""".encodeToByteArray())
                to Auth.errorGoogleRateLimited,
        )
        for ((answer, sentence) in refusals) {
            app.exchange = { answer }
            val state = continueWithGoogle().data!!.getQueryParameter("client_state")
            deliver("orbit://auth/google?ticket=fixture-ticket&state=$state")
            compose.waitUntil(60_000) { auth().message.value != null }
            compose.onNodeWithText(sentence(sentence)).assertExists()
            assertTrue(session().state.value is AuthState.SignedOut)
        }
        assertEquals(refusals.size, exchanges.size)
    }

    @Test fun aCallbackWithAnotherStateIsNeverExchangedAndTheSignInStillFinishes() {
        installCustomTabsBrowser()
        answerMethods(google = true)
        enterInstance("https://orbit.example")
        val state = continueWithGoogle().data!!.getQueryParameter("client_state")
        deliver("orbit://auth/google?ticket=planted-ticket&state=planted-state")
        compose.onNodeWithText(sentence(Auth.errorGoogleStateMismatch)).assertExists()
        assertTrue(exchanges.isEmpty())
        deliver("orbit://auth/google?ticket=fixture-ticket&state=$state")
        compose.waitUntil(60_000) { session().state.value is AuthState.SignedIn }
        assertEquals("fixture-ticket", Wire.decode(exchanges.single().api.body!!, GoogleExchangeRequest.serializer()).ticket)
    }

    /** fbe1c83af: one Google sign-in at a time. A second press while the first is open in the browser opens nothing, and the
     *  first one's answer still signs in. */
    @Test fun aSecondPressWhileGoogleSignInIsOpenOpensNothing() {
        installCustomTabsBrowser()
        answerMethods(google = true)
        enterInstance("https://orbit.example")
        val first = continueWithGoogle()
        // The button shows the sign-in under way and takes no press; Sign In waits for it too.
        compose.onNodeWithText("Continue with Google").assertIsNotEnabled()
        compose.onNode(hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate)).assertExists()
        compose.onNodeWithText("Email").performTextReplacement("fixture@example.test")
        compose.onNodeWithText("Password").performTextReplacement("fixture-password")
        compose.onNodeWithText("Sign In").assertIsNotEnabled()
        // A press that reaches the page before it has redrawn opens nothing either.
        var opened = 0
        auth().continueWithGoogle("https://orbit.example") { opened++; true }
        assertEquals(0, opened)
        assertNull(shadowOf(app).nextStartedActivity)
        val state = first.data!!.getQueryParameter("client_state")
        deliver("orbit://auth/google?ticket=fixture-ticket&state=$state")
        compose.waitUntil(60_000) { session().state.value is AuthState.SignedIn }
        assertEquals("fixture-ticket", Wire.decode(exchanges.single().api.body!!, GoogleExchangeRequest.serializer()).ticket)
    }

    /** Back in the app with no answer (the tab was closed, as closing iOS's sheet ends its sign-in), Google can start again; the
     *  answer the closed tab might still send belongs to a sign-in that is no longer waiting. */
    @Test fun backWithoutAnAnswerGoogleSignInCanStartAgain() {
        installCustomTabsBrowser()
        answerMethods(google = true)
        enterInstance("https://orbit.example")
        val first = continueWithGoogle().data!!.getQueryParameter("client_state")
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.onNodeWithText("Continue with Google").assertIsEnabled()
        val second = continueWithGoogle().data!!.getQueryParameter("client_state")
        assertNotEquals(first, second)
        deliver("orbit://auth/google?ticket=old-ticket&state=$first")
        compose.onNodeWithText(sentence(Auth.errorGoogleStateMismatch)).assertExists()
        deliver("orbit://auth/google?ticket=fixture-ticket&state=$second")
        compose.waitUntil(60_000) { session().state.value is AuthState.SignedIn }
        assertEquals("fixture-ticket", Wire.decode(exchanges.single().api.body!!, GoogleExchangeRequest.serializer()).ticket)
    }

    @Test fun aCallbackAfterTheVerifierIsGoneAsksToTryAgain() {
        // Nothing was started in this process, as after the system ended it while the browser was open.
        deliver("orbit://auth/google?ticket=fixture-ticket&state=from-before")
        compose.onNodeWithText(sentence(Auth.errorGoogleInterrupted)).assertExists()
        assertTrue(session().state.value is AuthState.SignedOut)
        assertTrue(exchanges.isEmpty())
    }

    @Test fun onlyOrbitAuthGoogleOpensTheRedirectActivity() {
        fun handlers(uri: String) = app.packageManager.queryIntentActivities(
            Intent(Intent.ACTION_VIEW, Uri.parse(uri)).addCategory(Intent.CATEGORY_BROWSABLE), 0,
        ).map { it.activityInfo.name }
        assertEquals(listOf(GoogleSignInRedirectActivity::class.java.name), handlers("orbit://auth/google?ticket=t&state=s"))
        assertEquals(emptyList<String>(), handlers("orbit://auth/other?ticket=t&state=s"))
        // An object deep link opens the app's own page, never the redirect.
        assertEquals(listOf(MainActivity::class.java.name), handlers("orbit://session/1"))
        // So does a bare orbit:// (the empty host, as iOS's DeepLink reads it), while a blank host is no link (A05h).
        assertEquals(listOf(MainActivity::class.java.name), handlers("orbit://"))
        assertEquals(listOf(MainActivity::class.java.name), handlers("orbit:///"))
        assertEquals(emptyList<String>(), handlers("orbit:// "))
    }

    private fun auth() = androidx.lifecycle.ViewModelProvider(compose.activity)[AuthViewModel::class.java]
}
