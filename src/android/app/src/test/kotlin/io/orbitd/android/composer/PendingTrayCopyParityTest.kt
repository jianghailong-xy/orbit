package io.orbitd.android.composer

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.reader.SteerDelivery
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * The tray's words are the web's and iOS's (docs/mocks/steer-tray) by the catalog key each client draws (`sessions.tray*`), read out of
 * the sources that say it there — web `PendingTray.tsx`, `WorkspaceView.tsx`, `Transcript.tsx` and `steerDelivery.ts`, OrbitKit
 * `PendingTray.swift` and `SteerDelivery.swift`, OrbitApp `PendingTrayView.swift`, `ComposerView.swift` and `ConsoleModel.swift`, which
 * may write a key's English instead. So are the words under a steer once it settled. A missing source fails, never skips.
 */
class PendingTrayCopyParityTest {
    private val root: File by lazy {
        val found = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }.firstOrNull { File(it, "src/web/src").isDirectory }
        assertNotNull("the repository root was not found above the test's working directory", found)
        found!!
    }
    private fun read(vararg paths: String) = paths.joinToString("\n") { path ->
        File(root, path).also { assertTrue("$path is missing", it.isFile) }.readText()
    }
    private val web by lazy { read("src/web/src/components/PendingTray.tsx", "src/web/src/components/WorkspaceView.tsx",
        "src/web/src/components/Transcript.tsx", "src/web/src/lib/steerDelivery.ts") }
    private val ios by lazy {
        read("src/macos/OrbitKit/Sources/OrbitKit/Transcript/PendingTray.swift", "src/macos/OrbitKit/Sources/OrbitKit/Transcript/SteerDelivery.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/PendingTrayView.swift", "src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
    }
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    /** This app says [words] for [key], another word in Chinese, and iOS draws the key or writes [literal]. */
    private fun assertNative(key: String, words: String, literal: String = "\"$words\"", args: Map<String, Any> = emptyMap()) {
        assertEquals(key, ENGLISH.t(key, args), words)
        assertNotEquals("$key has no Chinese", words, zh.t(key, args))
        assertTrue("iOS says \"$words\"", ios.contains("OrbitL10n.${key.replaceFirstChar(Char::uppercase)}") || ios.contains(literal))
    }

    private fun assertShared(key: String, words: String, literal: String = "\"$words\"", args: Map<String, Any> = emptyMap()) {
        assertNative(key, words, literal, args)
        assertTrue("the web draws $key", web.contains("'$key'"))
    }

    @Test fun everyClientSaysTheTrayTheSameWay() {
        assertShared(Sessions.trayQueued, PendingTray.QUEUED)
        assertShared(Sessions.trayWithdrawing, PendingTray.WITHDRAWING)
        assertShared(Sessions.traySteer, PendingTray.STEER)
        assertShared(Sessions.traySteerHint, PendingTray.STEER_HINT)
        assertShared(Sessions.trayWithdraw, PendingTray.WITHDRAW)
        assertShared(Sessions.trayWithdrawHint, PendingTray.WITHDRAW_HINT)
        assertShared(Sessions.trayQueueForNextTurn, PendingTray.QUEUE_FOR_NEXT_TURN)
        assertShared(Sessions.traySteerRefused, PendingTray.STEER_REFUSED)
        assertShared(Sessions.traySteerUnsupported, PendingTray.STEER_UNSUPPORTED)
        assertShared(Sessions.trayTurnOver, PendingTray.TURN_OVER)
        assertShared(Sessions.trayLabel, PendingTray.LABEL)
        assertShared(Sessions.trayTooLate, PendingTray.TOO_LATE)
        assertShared(Sessions.trayCouldNotWithdraw, PendingTray.COULDNT_WITHDRAW)
        assertShared(Sessions.trayStateSending, SteerDelivery.label(null))
        assertShared(Sessions.trayStateWaiting, SteerDelivery.label("written"))
        assertShared(Sessions.trayAlreadyRead, PendingTray.alreadyRead("claude"), " has already read it.\"", mapOf("engine" to "Claude"))
        // What only the native clients say: a row's direction aloud, and a queued message the runner took first.
        assertNative(Sessions.trayIntoTurn, PendingTray.INTO_TURN)
        assertNative(Sessions.trayNextTurn, PendingTray.NEXT_TURN)
        assertNative(Sessions.trayAlreadyProcessing, PendingTray.ALREADY_PROCESSING)
        assertEquals(listOf("Messages not read yet", "Queued for next turn", "Withdrawing…", "Steer", "Send into the current turn now", "Withdraw",
            "Withdraw — back to the composer", "Queue for next turn"), listOf(PendingTray.LABEL, PendingTray.QUEUED, PendingTray.WITHDRAWING,
            PendingTray.STEER, PendingTray.STEER_HINT, PendingTray.WITHDRAW, PendingTray.WITHDRAW_HINT, PendingTray.QUEUE_FOR_NEXT_TURN))
    }

    @Test fun everyClientSaysHowASteerCameOutTheSameWay() {
        // The state line under a settled steer: web `steerDeliveryState`, OrbitKit `SteerDelivery.state(_:)`.
        mapOf("acknowledged" to Sessions.trayStateRead, SteerDelivery.REQUEUED to Sessions.trayStateRequeued, "failed" to Sessions.trayStateNotDelivered,
            "unconfirmed" to Sessions.trayStateUnconfirmed).forEach { (delivery, key) -> assertShared(key, SteerDelivery.label(delivery)) }
        // The web's way back to the composer — under a bubble, under a receipt and under a Not sent bubble — and a discard it refused.
        assertEquals("under the bubble, under the receipt and under a Not sent bubble", 3, web.split("t('${Sessions.trayPutBack}')").size - 1)
        assertEquals("Put back in the composer", SteerDelivery.PUT_BACK)
        assertShared(Sessions.trayCouldNotDiscard, SteerDelivery.COULDNT_DISCARD)
        // Why a steer did not land, each code to its words (web `deliveryFailureExplanation`), and the server's reason for any other.
        val explanation = web.substringAfter("export function deliveryFailureExplanation(").substringBefore("\n}\n")
        val codes = mapOf("CURRENT_WORK_TARGET_COMPLETED" to Sessions.trayWhyTurnFinished, "CURRENT_WORK_INTERRUPTED" to Sessions.trayWhyInterrupted,
            "CURRENT_WORK_SESSION_ENDED" to Sessions.trayWhySessionEnded, "CURRENT_WORK_SESSION_FINALIZED" to Sessions.trayWhySessionEnded,
            "CURRENT_WORK_SESSION_REAPED" to Sessions.trayWhyRunnerGone, "CURRENT_WORK_RUNTIME_REJECTED" to Sessions.trayWhyRejected)
        codes.forEach { (code, key) ->
            assertNative(key, SteerDelivery.failureExplanation(code, "the server's reason")!!)
            assertTrue("the web says $key for $code",
                Regex("case '$code':\\s*(?:case '[A-Z_]+':\\s*)*return t\\('${Regex.escape(key)}'\\);").containsMatchIn(explanation))
        }
        assertEquals("no code the web explains is left to the server's reason here", codes.size, Regex("case '").findAll(explanation).count())
        assertEquals("the server's reason", SteerDelivery.failureExplanation("CURRENT_WORK_SOMETHING_NEW", "the server's reason"))
        assertNull(SteerDelivery.failureExplanation(null, null))
    }

    @Test fun aRefusedSteerSaysWhyInTheReadersTerms() {
        assertEquals("This agent can't take a message mid-turn. It stays queued for the next turn.", PendingTray.steerRefusal("STEER_UNSUPPORTED"))
        for (reason in listOf("NO_CURRENT_WORK", "TARGET_LEASE_EXPIRED", null)) {
            assertEquals("The turn is over or being stopped. It stays queued for the next turn.", PendingTray.steerRefusal(reason))
        }
        assertEquals("Codex has already read it.", PendingTray.alreadyRead("codex"))
        assertEquals("The agent has already read it.", PendingTray.alreadyRead("kimi"))
    }
}
