package io.orbitd.android.auth

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.GoogleCallback
import io.orbitd.android.core.auth.SecureStorageException
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.InvalidServerAddress
import io.orbitd.android.core.net.NetworkException
import io.orbitd.android.core.net.ServerAddress
import io.orbitd.android.core.net.me
import io.orbitd.android.core.protocol.SignInMethods
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

enum class AuthMessage {
    INVALID_ADDRESS, INVALID_CREDENTIALS, TOO_MANY_ATTEMPTS, NETWORK, STORAGE, SERVER, UNEXPECTED,
    GOOGLE_FAILED, GOOGLE_UNAVAILABLE, GOOGLE_INTERRUPTED, GOOGLE_STATE_MISMATCH,
    // Refusals the server names by code (docs/google-sign-in-design.md §4.1–4.3, §5.2, §5.5).
    ACCOUNT_DISABLED, SETUP_REQUIRED, GOOGLE_NOT_CONFIGURED, GOOGLE_RATE_LIMITED, GOOGLE_SIGN_IN_BUSY,
    GOOGLE_BAD_REQUEST, GOOGLE_FLOW_EXPIRED, GOOGLE_CANCELLED, GOOGLE_EXCHANGE_FAILED, GOOGLE_EMAIL_UNVERIFIED,
    GOOGLE_FLOW_MISMATCH, GOOGLE_EMAIL_AMBIGUOUS, GOOGLE_ACCOUNT_MISMATCH, GOOGLE_EMAIL_NOT_AUTHORITATIVE,
    GOOGLE_ACCOUNT_NOT_FOUND,
    // Sign in with Apple's refusals: Android never calls /auth/apple; the sentences are kept equal to iOS's (LoginCopyParityTest).
    APPLE_NOT_CONFIGURED, APPLE_SIGN_IN_FAILED, APPLE_EMAIL_MISSING, APPLE_EMAIL_AMBIGUOUS, APPLE_ACCOUNT_MISMATCH,
    APPLE_EMAIL_NOT_AUTHORITATIVE, APPLE_ACCOUNT_NOT_FOUND,
}

class AuthViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as OrbitApplication
    private val session = app.session
    private val google = app.googleSignIn
    val state = session.state
    private val mutableMessage = MutableStateFlow<AuthMessage?>(null)
    val message = mutableMessage.asStateFlow()
    private var attempt = 0
    private val mutableGoogleBusy = MutableStateFlow(false)
    /** A Google sign-in this page started is open in the browser, or its ticket is being traded (iOS `googleBusy`). */
    val googleBusy = mutableGoogleBusy.asStateFlow()
    private var googleStep: GoogleStep? = null
        set(value) { field = value; mutableGoogleBusy.value = value != null }

    init {
        viewModelScope.launch {
            try {
                session.restore()
                val signedIn = state.value as? AuthState.SignedIn
                // Verifies a restored login, including reactive rotation if the access token expired.
                if (signedIn != null) session.me(signedIn.handle)
            } catch (_: CancellationException) { /* A newer login owns the screen. */ }
            catch (error: Exception) { mutableMessage.value = messageFor(error) }
        }
    }

    fun login(address: String, email: String, password: String) = signIn(::messageFor) {
        val server = ServerAddress.parse(address)
        session.login(server, email.trim(), password)
    }

    /**
     * Settings → Delete Account: deletes the account, which signs out here, then lets push go of this device's notifications (the
     * server dropped its registration with the account). Run in the view model's scope, so that Settings leaving the screen as the
     * session ends cuts nothing short. Throws what the server answered, still signed in.
     */
    suspend fun deleteAccount(handle: SessionHandle) = viewModelScope.async {
        session.deleteAccount(handle)
        app.push.beforeSignOut()
    }.await()

    fun logout() {
        val mine = ++attempt
        mutableMessage.value = null
        googleStep = null
        viewModelScope.launch {
            try {
                app.push.beforeSignOut()
                if (mine == attempt) session.logout()
            } catch (error: Exception) { if (mine == attempt) mutableMessage.value = messageFor(error) }
        }
    }

    /** What the instance at [address] offers; null — the password alone — when it cannot say. */
    suspend fun signInMethods(address: String): SignInMethods? {
        val server = try {
            ServerAddress.parse(address)
        } catch (_: InvalidServerAddress) { return null }
        return try { session.signInMethods(server) } catch (error: CancellationException) { throw error }
        catch (_: Exception) { null }
    }

    /** The email the last password sign-in on the instance at [address] used (A03c), for the login page to prefill. */
    suspend fun rememberedEmail(address: String): String? {
        val server = try {
            ServerAddress.parse(address)
        } catch (_: InvalidServerAddress) { return null }
        return session.rememberedEmail(server)
    }

    /** Opens the instance's Google sign-in with [open]; its answer comes back to [handleGoogleCallback]. */
    fun continueWithGoogle(address: String, open: (String) -> Boolean) {
        // A second press before the button has redrawn as disabled: one sign-in at a time (iOS fbe1c83af).
        if (googleStep != null || state.value is AuthState.SigningIn) return
        ++attempt
        mutableMessage.value = null
        val server = try {
            ServerAddress.parse(address)
        } catch (_: InvalidServerAddress) {
            mutableMessage.value = AuthMessage.INVALID_ADDRESS
            return
        }
        googleStep = GoogleStep.BROWSER
        if (!open(google.begin(server))) {
            google.abandon()
            googleStep = null
            mutableMessage.value = AuthMessage.GOOGLE_UNAVAILABLE
        }
    }

    /**
     * The app is in front again. With no answer from the browser (its tab was closed, as closing iOS's sheet ends a sign-in),
     * Google can be started again. The sign-in stays waiting until then, so an answer that still comes is taken.
     */
    fun onResumed() {
        if (googleStep == GoogleStep.BROWSER) googleStep = null
    }

    /** An address the app was opened with: a Google sign-in's answer finishes the sign-in this process started. */
    fun handleGoogleCallback(uri: String) {
        val failure = when (val callback = google.complete(uri)) {
            GoogleCallback.NotGoogle -> return
            is GoogleCallback.Ticket -> {
                googleStep = GoogleStep.EXCHANGE
                return signIn(::googleMessageFor, done = { if (googleStep == GoogleStep.EXCHANGE) googleStep = null }) {
                    session.loginWithGoogleTicket(callback.server, callback.ticket, callback.codeVerifier)
                }
            }
            GoogleCallback.Interrupted -> AuthMessage.GOOGLE_INTERRUPTED
            GoogleCallback.StateMismatch -> AuthMessage.GOOGLE_STATE_MISMATCH
            is GoogleCallback.Refused -> refusalMessage(callback.code) ?: AuthMessage.GOOGLE_FAILED
        }
        ++attempt
        googleStep = null
        mutableMessage.value = failure
    }

    private fun signIn(describe: (Exception) -> AuthMessage, done: () -> Unit = {}, block: suspend () -> Unit) {
        val mine = ++attempt
        mutableMessage.value = null
        viewModelScope.launch {
            try {
                // A login switches accounts: the previous login's push binding goes first, and a newer attempt
                // that started while it went owns the screen.
                app.push.beforeSignOut()
                if (mine == attempt) block()
            }
            catch (_: CancellationException) { /* Superseded or cancelled. */ }
            catch (error: Exception) { if (mine == attempt) mutableMessage.value = describe(error) }
            finally { done() }
        }
    }
}

/** Where a Google sign-in this page started stands: open in the browser, or its ticket being traded. */
private enum class GoogleStep { BROWSER, EXCHANGE }

/**
 * Why signing in or restoring failed: a code the server names comes first, so no refusal reads as a wrong password; then, as
 * iOS LoginFailure.message says it (40a70be24), the server turning the form down, the server out of reach, the server broken,
 * or an answer that is no Orbit sign-in.
 */
internal fun messageFor(error: Exception): AuthMessage = when (error) {
    is InvalidServerAddress -> AuthMessage.INVALID_ADDRESS
    is SecureStorageException -> AuthMessage.STORAGE
    is ApiError -> refusalMessage(error.code) ?: when (error.status) {
        // 400 is the server refusing the form itself, such as an email it can't read as one.
        400, 401, 403, 422 -> AuthMessage.INVALID_CREDENTIALS
        // The password login's budget of wrong passwords is spent; its 429 has no code.
        429 -> AuthMessage.TOO_MANY_ATTEMPTS
        in 500..599 -> AuthMessage.SERVER
        else -> AuthMessage.UNEXPECTED
    }
    is NetworkException -> AuthMessage.NETWORK
    else -> AuthMessage.UNEXPECTED
}

/** Why a Google ticket's exchange failed (§4.3). Never that the password is wrong: none was asked for. */
internal fun googleMessageFor(error: Exception): AuthMessage =
    if (error !is ApiError) messageFor(error)
    else refusalMessage(error.code) ?: when (error.status) {
        // The exchange's rate limit answers 429 without a code (§7.4).
        429 -> AuthMessage.GOOGLE_RATE_LIMITED
        in 500..599 -> AuthMessage.SERVER
        else -> AuthMessage.GOOGLE_FAILED
    }

/** A refusal's own sentence, by the code a URL or a response body names; null for any other text. */
internal fun refusalMessage(code: String?): AuthMessage? = when (code) {
    "ACCOUNT_DISABLED" -> AuthMessage.ACCOUNT_DISABLED
    "SETUP_REQUIRED" -> AuthMessage.SETUP_REQUIRED
    "GOOGLE_NOT_CONFIGURED" -> AuthMessage.GOOGLE_NOT_CONFIGURED
    "GOOGLE_RATE_LIMITED" -> AuthMessage.GOOGLE_RATE_LIMITED
    "GOOGLE_SIGN_IN_BUSY" -> AuthMessage.GOOGLE_SIGN_IN_BUSY
    "GOOGLE_BAD_REQUEST" -> AuthMessage.GOOGLE_BAD_REQUEST
    "GOOGLE_FLOW_EXPIRED" -> AuthMessage.GOOGLE_FLOW_EXPIRED
    "GOOGLE_CANCELLED" -> AuthMessage.GOOGLE_CANCELLED
    "GOOGLE_EXCHANGE_FAILED" -> AuthMessage.GOOGLE_EXCHANGE_FAILED
    "GOOGLE_EMAIL_UNVERIFIED" -> AuthMessage.GOOGLE_EMAIL_UNVERIFIED
    "GOOGLE_FLOW_MISMATCH" -> AuthMessage.GOOGLE_FLOW_MISMATCH
    "GOOGLE_EMAIL_AMBIGUOUS" -> AuthMessage.GOOGLE_EMAIL_AMBIGUOUS
    "GOOGLE_ACCOUNT_MISMATCH" -> AuthMessage.GOOGLE_ACCOUNT_MISMATCH
    "GOOGLE_EMAIL_NOT_AUTHORITATIVE" -> AuthMessage.GOOGLE_EMAIL_NOT_AUTHORITATIVE
    "GOOGLE_ACCOUNT_NOT_FOUND" -> AuthMessage.GOOGLE_ACCOUNT_NOT_FOUND
    "APPLE_NOT_CONFIGURED" -> AuthMessage.APPLE_NOT_CONFIGURED
    "APPLE_SIGN_IN_FAILED" -> AuthMessage.APPLE_SIGN_IN_FAILED
    "APPLE_EMAIL_MISSING" -> AuthMessage.APPLE_EMAIL_MISSING
    "APPLE_EMAIL_AMBIGUOUS" -> AuthMessage.APPLE_EMAIL_AMBIGUOUS
    "APPLE_ACCOUNT_MISMATCH" -> AuthMessage.APPLE_ACCOUNT_MISMATCH
    "APPLE_EMAIL_NOT_AUTHORITATIVE" -> AuthMessage.APPLE_EMAIL_NOT_AUTHORITATIVE
    "APPLE_ACCOUNT_NOT_FOUND" -> AuthMessage.APPLE_ACCOUNT_NOT_FOUND
    else -> null
}
