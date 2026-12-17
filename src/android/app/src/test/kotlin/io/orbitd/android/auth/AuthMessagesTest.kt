package io.orbitd.android.auth

import io.orbitd.android.core.auth.SecureStorageException
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.InvalidServerAddress
import io.orbitd.android.core.net.NetworkException
import io.orbitd.android.core.protocol.ProtocolException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AuthMessagesTest {
    private fun refusal(status: Int, code: String? = null) = ApiError.parse(status,
        (if (code == null) """{"message":"refused"}""" else """{"code":"$code","message":"refused"}""").encodeToByteArray())

    @Test fun everyCodeTheServerSendsHasItsOwnMessage() {
        val codes = mapOf(
            "ACCOUNT_DISABLED" to AuthMessage.ACCOUNT_DISABLED,
            "SETUP_REQUIRED" to AuthMessage.SETUP_REQUIRED,
            "GOOGLE_NOT_CONFIGURED" to AuthMessage.GOOGLE_NOT_CONFIGURED,
            "GOOGLE_RATE_LIMITED" to AuthMessage.GOOGLE_RATE_LIMITED,
            "GOOGLE_SIGN_IN_BUSY" to AuthMessage.GOOGLE_SIGN_IN_BUSY,
            "GOOGLE_BAD_REQUEST" to AuthMessage.GOOGLE_BAD_REQUEST,
            "GOOGLE_FLOW_EXPIRED" to AuthMessage.GOOGLE_FLOW_EXPIRED,
            "GOOGLE_CANCELLED" to AuthMessage.GOOGLE_CANCELLED,
            "GOOGLE_EXCHANGE_FAILED" to AuthMessage.GOOGLE_EXCHANGE_FAILED,
            "GOOGLE_EMAIL_UNVERIFIED" to AuthMessage.GOOGLE_EMAIL_UNVERIFIED,
            "GOOGLE_FLOW_MISMATCH" to AuthMessage.GOOGLE_FLOW_MISMATCH,
            "GOOGLE_EMAIL_AMBIGUOUS" to AuthMessage.GOOGLE_EMAIL_AMBIGUOUS,
            "GOOGLE_ACCOUNT_MISMATCH" to AuthMessage.GOOGLE_ACCOUNT_MISMATCH,
            "GOOGLE_EMAIL_NOT_AUTHORITATIVE" to AuthMessage.GOOGLE_EMAIL_NOT_AUTHORITATIVE,
            "GOOGLE_ACCOUNT_NOT_FOUND" to AuthMessage.GOOGLE_ACCOUNT_NOT_FOUND,
            "APPLE_NOT_CONFIGURED" to AuthMessage.APPLE_NOT_CONFIGURED,
            "APPLE_SIGN_IN_FAILED" to AuthMessage.APPLE_SIGN_IN_FAILED,
            "APPLE_EMAIL_MISSING" to AuthMessage.APPLE_EMAIL_MISSING,
            "APPLE_EMAIL_AMBIGUOUS" to AuthMessage.APPLE_EMAIL_AMBIGUOUS,
            "APPLE_ACCOUNT_MISMATCH" to AuthMessage.APPLE_ACCOUNT_MISMATCH,
            "APPLE_EMAIL_NOT_AUTHORITATIVE" to AuthMessage.APPLE_EMAIL_NOT_AUTHORITATIVE,
            "APPLE_ACCOUNT_NOT_FOUND" to AuthMessage.APPLE_ACCOUNT_NOT_FOUND,
        )
        codes.forEach { (code, message) -> assertEquals(code, message, refusalMessage(code)) }
        assertEquals(codes.size, codes.values.toSet().size)
        // A code arrives in a URL or a body, so anything at all may: only the codes above have a sentence.
        for (other in listOf(null, "", "google_cancelled", "toString", "NETWORK", "INVALID_CREDENTIALS")) {
            assertNull(other, refusalMessage(other))
        }
    }

    @Test fun aPasswordLoginReadsTheCodeBeforeTheStatus() {
        assertEquals(AuthMessage.ACCOUNT_DISABLED, messageFor(refusal(401, "ACCOUNT_DISABLED")))
        assertEquals(AuthMessage.ACCOUNT_DISABLED, messageFor(refusal(403, "ACCOUNT_DISABLED")))
        assertEquals(AuthMessage.INVALID_ADDRESS, messageFor(InvalidServerAddress()))
        assertEquals(AuthMessage.STORAGE, messageFor(SecureStorageException()))
    }

    /** iOS LoginFailure.message (40a70be24): why a password sign-in failed, so a refused form never reads as an unreachable server. */
    @Test fun aFailedPasswordLoginSaysWhetherTheCredentialsTheServerOrTheAddressFailed() {
        // The server turned the form down (400 is a form it can't read, such as an email that isn't one).
        for (status in listOf(400, 401, 403, 422)) assertEquals("HTTP $status", AuthMessage.INVALID_CREDENTIALS, messageFor(refusal(status)))
        // A code this app doesn't know yet is still a refusal of the credentials, as before the codes.
        assertEquals(AuthMessage.INVALID_CREDENTIALS, messageFor(refusal(401, "SOMETHING_NEW")))
        assertEquals(AuthMessage.INVALID_CREDENTIALS, messageFor(refusal(403, "SOMETHING_NEW")))
        // The budget of wrong passwords is spent: the server's 429, which has no code.
        assertEquals(AuthMessage.TOO_MANY_ATTEMPTS, messageFor(refusal(429)))
        for (status in listOf(500, 502, 503, 504)) assertEquals("HTTP $status", AuthMessage.SERVER, messageFor(refusal(status)))
        assertEquals(AuthMessage.NETWORK, messageFor(NetworkException()))
        // Whatever answered is no Orbit sign-in: a 404, or a body that isn't one.
        assertEquals(AuthMessage.UNEXPECTED, messageFor(refusal(404)))
        assertEquals(AuthMessage.UNEXPECTED, messageFor(ProtocolException()))
        assertEquals(AuthMessage.UNEXPECTED, messageFor(IllegalStateException()))
    }

    @Test fun aGoogleExchangeNeverReadsAsAWrongPassword() {
        assertEquals(AuthMessage.GOOGLE_ACCOUNT_NOT_FOUND, googleMessageFor(refusal(403, "GOOGLE_ACCOUNT_NOT_FOUND")))
        assertEquals(AuthMessage.GOOGLE_FLOW_MISMATCH, googleMessageFor(refusal(400, "GOOGLE_FLOW_MISMATCH")))
        assertEquals(AuthMessage.ACCOUNT_DISABLED, googleMessageFor(refusal(403, "ACCOUNT_DISABLED")))
        // The exchange's rate limit answers 429 without a code.
        assertEquals(AuthMessage.GOOGLE_RATE_LIMITED, googleMessageFor(refusal(429)))
        assertEquals(AuthMessage.GOOGLE_FAILED, googleMessageFor(refusal(401)))
        assertEquals(AuthMessage.GOOGLE_FAILED, googleMessageFor(refusal(400, "SOMETHING_NEW")))
        assertEquals(AuthMessage.SERVER, googleMessageFor(refusal(503)))
        assertEquals(AuthMessage.STORAGE, googleMessageFor(SecureStorageException()))
        assertEquals(AuthMessage.NETWORK, googleMessageFor(NetworkException()))
        assertEquals(AuthMessage.UNEXPECTED, googleMessageFor(ProtocolException()))
    }
}
