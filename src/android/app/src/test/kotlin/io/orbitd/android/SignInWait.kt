package io.orbitd.android

import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.realtime.RealtimeState

/** Waits until the app is signed in and has read its directory. A wait that runs out says where it stopped: a state that last
 * moved long before the end is stuck, one still moving is slow. */
internal fun AndroidComposeTestRule<*, MainActivity>.awaitSignedIn(timeoutMillis: Long = 60_000) {
    val started = System.nanoTime()
    val seen = mutableListOf<Pair<Long, String>>()
    try {
        waitUntil(timeoutMillis) {
            // Read on every poll: reading the activity runs what waits on the main looper, and the sign-in moves on there.
            val app = activity.application as OrbitApplication
            val auth = app.session.state.value
            val realtime = app.realtime.state.value
            val now = "${auth::class.simpleName} ${realtime.progress()}"
            if (seen.lastOrNull()?.second != now) seen += (System.nanoTime() - started) / 1_000_000 to now
            auth is AuthState.SignedIn && realtime.directoryFresh
        }
    } catch (timeout: ComposeTimeoutException) {
        throw AssertionError("not signed in with a fresh directory after $timeoutMillis ms; states seen:\n" +
            seen.takeLast(20).joinToString("\n") { (ms, state) -> "  +$ms ms $state" }, timeout)
    }
}

/** What the directory waits on, without its rows: a failed test's report names no account. */
private fun RealtimeState.progress() = "handle=${handle != null} fresh=$directoryFresh refreshing=$directoryRefreshing " +
    "cached=$directoryCached restored=$directoryRestored directoryError=$directoryError control=$controlConnection " +
    "connects=$controlConnects controlError=$controlError"
