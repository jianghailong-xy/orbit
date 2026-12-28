package io.orbitd.android.reader

import io.orbitd.android.core.cards.CoordinatorQuestions
import io.orbitd.android.core.cards.CoordinatorQueue
import io.orbitd.android.core.cards.OwnerAnswerLine
import io.orbitd.android.core.cards.OwnerReview
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The owner's answer handed to the coordinator says the same line on every client: OrbitKit's `OwnerAnswer.swift`, the web's
 * `OwnerAnswerLine.tsx` and `OwnerAnswerLine.kt` draw the same catalog keys, and the kinds a card can be are OrbitKit's. Drawn as its
 * question's Answered card, it says the web card's words (`CoordinatorQuestionCard.tsx`). A missing counterpart is a failure, never a
 * skip (ProjectCopyParityTest's rule). */
class OwnerAnswerCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun read(path: String) = File(root, path).also { assertTrue("$path is gone", it.isFile) }.readText()
    private val swift = read("src/macos/OrbitKit/Sources/OrbitKit/Transcript/OwnerAnswer.swift")
    private val webLine = read("src/web/src/components/OwnerAnswerLine.tsx")
    private val webReader = read("src/web/src/lib/ownerAnswer.ts")
    private val webQuestion = read("src/web/src/components/CoordinatorQuestionCard.tsx")

    private fun assertHas(source: String, file: String, needle: String) =
        assertTrue("$file no longer contains $needle", source.contains(needle))

    @Test fun theLineIsTheSameCatalogKeysOnEveryClient() {
        val kit = swift + read("src/macos/OrbitApp/Sources/OrbitApp/Views/OwnerAnswerLineView.swift")
        val android = read("src/android/core/src/main/kotlin/io/orbitd/android/core/cards/OwnerAnswerLine.kt")
        val sharedKeys = listOf("ownerAnswerSent", "ownerAnswerTold", "ownerAnswerUndelivered")
        sharedKeys.forEach { key ->
            assertHas(webLine, "OwnerAnswerLine.tsx", "'sessions.$key'")
            assertHas(kit, "OwnerAnswer.swift", "OrbitL10n.Sessions.$key")
            assertHas(android, "OwnerAnswerLine.kt", "Sessions.$key")
        }
        assertHas(webLine, "OwnerAnswerLine.tsx", "t('sessions.ownerAnswerSent', { time: decisionReceiptTime(card.deliveredAt, undefined, dateLocales(resolved)) })")
    }

    @Test fun theEnglishIsUnchangedAndTheChineseIsTheCatalogs() {
        val card = buildJsonObject { put("deliveredAt", "2026-10-09T08:29:00Z") }
        val now = Instant.parse("2026-10-09T09:00:00Z")
        val time = OwnerReview.receiptTime("2026-10-09T08:29:00Z", now, ZoneOffset.UTC)
        assertEquals("What the coordinator was told", OwnerAnswerLine.told)
        assertEquals("The session has not confirmed it received this.", OwnerAnswerLine.undelivered)
        assertEquals("Sent to the coordinator · $time", OwnerAnswerLine.line(card, now, ZoneOffset.UTC))
        assertEquals(CoordinatorQueue.sentLine(time), OwnerAnswerLine.line(card, now, ZoneOffset.UTC))
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        assertEquals("已发送给协调者 · $time", OwnerAnswerLine.line(card, now, ZoneOffset.UTC, zh))
        assertEquals("协调者收到的内容", zh.t(Sessions.ownerAnswerTold))
    }

    /** The answered card a turn draws in its place says, while the turn waits on the queue, the web's queued line, and when its delivery
     * went unconfirmed, the line's own words, as the web card does. */
    @Test fun theAnsweredCardSaysTheWebCardsWords() {
        assertHas(webQuestion, "CoordinatorQuestionCard.tsx", "t('sessions.approvalCoordinatorQueued')")
        assertHas(webLine, "OwnerAnswerLine.tsx", "notice: undelivered ? t('sessions.ownerAnswerUndelivered') : null")
    }

    /** The answered card opens in place, not in a sheet (board card-ui-polish ③): folded it says View details, unfolded Hide details —
     * the web card's `VIEW_DETAILS`/`HIDE_DETAILS` and OrbitKit's `viewDetails`/`hideDetails`, and the web unfolds it by `setOpen`. */
    @Test fun theAnsweredCardOpensInPlaceInTheWebsAndOrbitKitsWords() {
        val kit = read("src/macos/OrbitKit/Sources/OrbitKit/App/OwnerItemCards.swift")
        assertHas(webQuestion, "CoordinatorQuestionCard.tsx", "t('sessions.approvalCoordinatorViewDetails')")
        assertHas(webQuestion, "CoordinatorQuestionCard.tsx", "t('sessions.approvalCoordinatorHideDetails')")
        assertHas(webQuestion, "CoordinatorQuestionCard.tsx", "onClick={() => setOpen(!open)}")
        assertHas(kit, "OwnerItemCards.swift", "public static let viewDetails = \"${CoordinatorQuestions.viewDetails}\"")
        assertHas(kit, "OwnerItemCards.swift", "public static let hideDetails = \"${CoordinatorQuestions.hideDetails}\"")
    }

    @Test fun aCardIsTheSameKindsOnEveryClient() {
        listOf("COORDINATOR_QUESTION", "DONE_REQUEST").forEach { kind ->
            assertHas(swift, "OwnerAnswer.swift", "= \"$kind\"")
            assertHas(webReader, "ownerAnswer.ts", "card.kind !== '$kind'")
        }
    }
}
