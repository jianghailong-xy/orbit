package io.orbitd.android.core.cards

import io.orbitd.android.core.cards.ApprovalCopyParity.assertTranslated
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

/** The words a card is drawn with ([labelIn], [titleIn], [statusIn]): in English what the model itself carries, in Simplified Chinese
 * the catalog's. */
class CardWordsTest {
    private val english = OrbitL10n(UiLanguage.EN)
    private fun card(family: CardFamily, title: String, status: String? = null, key: String = "k", tool: String? = null) = InteractionCard(
        key, family, title, JsonObject(tool?.let { mapOf("toolName" to JsonPrimitive(it)) }.orEmpty()), sessionId = "s", objectId = "o",
        binding = "b", status = status)

    @Test fun everyPressReadsInEnglishAsTheModelHasIt() {
        CardVerb.entries.forEach { assertEquals(it.name, it.label, it.labelIn(english)) }
    }

    @Test fun orbitsOwnPressesAreTranslated() {
        listOf(CardVerb.CONFIRM_EVIDENCE, CardVerb.CONFIRM_OWNER, CardVerb.SEND_BACK, CardVerb.APPROVE_CRITERIA, CardVerb.REJECT_CRITERIA,
            CardVerb.CONFIRM_CRITERIA, CardVerb.REOPEN_TASK, CardVerb.RESTART_TASK, CardVerb.ALLOW, CardVerb.DENY, CardVerb.CHAT)
            .forEach { verb -> assertTranslated(verb.label) { verb.labelIn(it) } }
    }

    @Test fun aCardsHeadingAndStatusAreTranslated() {
        listOf(OwnerReview.confirmedHeading, OwnerReview.sentBackHeading).forEach { heading ->
            assertTranslated(heading) { card(CardFamily.OWNER_CONFIRMATION, heading).titleIn(it) }
        }
        assertTranslated(LandingCheckCopy.confirmTitle) { card(CardFamily.TOOL, LandingCheckCopy.confirmTitle, tool = ApprovalRules.mergeCheckChange).titleIn(it) }
        listOf("Recorded", "Expired").forEach { status -> assertTranslated(status) { card(CardFamily.TOOL, "t", status).statusIn(it)!! } }
        assertEquals("a state only the server names", "SOMETHING_NEW", card(CardFamily.TOOL, "t", "SOMETHING_NEW").statusIn(ApprovalCopyParity.zh))
    }

    @Test fun theLineToTheCoordinatorIsTranslated() {
        assertTranslated("Sent to the coordinator") { CoordinatorQueue.sentLine(null, it) }
        assertTranslated("Sent to the coordinator · 08:29") { CoordinatorQueue.sentLine("08:29", it) }
    }
}
