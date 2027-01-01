package io.orbitd.android.core.assistant

import io.orbitd.android.core.cards.fixture
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.cards.objects
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.protocol.Wire
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The answer parser on the cases every client shares (help-ask-answer.fixture.json), and the link rules on the web's (helpContent.test.ts). */
class AssistantLogicTest {
    private val en = OrbitL10n(UiLanguage.EN)

    /** The cases every client reads the same way. */
    private val shared = fixture("help-ask-answer.fixture.json")
    private fun each(cases: String, check: (JsonObject) -> Unit) = shared.objects(cases).also { assertTrue(it.isNotEmpty()) }.forEach(check)

    @Test fun eachSharedAnswerReadsAsOnTheWeb() = each("answers") { case ->
        val name = case.text("name")
        val parsed = AssistantLogic.parseAnswer(case.text("text")!!)
        assertEquals(name, case.text("body"), parsed.body)
        assertEquals(name, case.objects("sources").map { AssistantSource(it["n"]!!.jsonPrimitive.int, it.text("title")!!, it.text("path")!!) }, parsed.sources)
        assertEquals(name, case.objects("buttons").map { AssistantLinkButton(it.text("label")!!, it.text("href")!!) }, parsed.buttons)
    }

    @Test fun eachSharedDraftReadsAsOnTheWeb() = each("drafts") { case ->
        assertEquals(case.text("name"), case.text("body"), AssistantLogic.parseDraft(case.text("text")!!).body)
    }

    @Test fun aDraftShowsNothingHalfWrittenAtAnyPointAndOnlyAddsWords() {
        val streamed = shared.obj("streamed")!!
        val answer = streamed.text("text")!!
        var before = ""
        for (end in 1..answer.length) {
            val draft = AssistantLogic.parseDraft(answer.take(end))
            assertFalse(draft.body, Regex("""[\[\]]|orbit:|Sources|machine-offline""").containsMatchIn(draft.body.replace("[1](cite:1)", "")))
            assertTrue(draft.sources.isEmpty() && draft.buttons.isEmpty())
            assertTrue("$before → ${draft.body}", draft.body.startsWith(before.trimEnd()))
            before = draft.body
        }
        assertEquals(streamed.text("body"), before)
    }

    @Test fun onlyACitationLinkHasASourceNumber() {
        assertEquals(12, AssistantLogic.citation("cite:12"))
        assertNull(AssistantLogic.citation("https://x.test"))
        assertNull(AssistantLogic.citation("cite:x"))
    }

    // resolveLink

    private val account = AssistantAccount(machines = listOf("m-online" to false, "m-offline" to true), workspaces = listOf("w-recent", "w-old"))

    @Test fun eachSharedLinkOpensItsPage() = each("links") { case ->
        assertEquals(case.text("path"), AssistantLogic.resolveLink(case.text("href")!!, AssistantAccount()))
    }

    @Test fun anInAppLinkResolvesForTheReader() {
        fun to(href: String, account: AssistantAccount = this.account) = AssistantLogic.resolveLink(href, account)
        assertEquals("/settings/providers/new", to("orbit:/settings/providers/new"))
        assertEquals("/waiting", to("orbit:/waiting"))
        assertEquals("/settings/machines/m-offline", to("orbit:/settings/machines/:id"))
        assertEquals("/settings/machines/m-offline", to("orbit:/settings/machines/:machine"))
        assertEquals("/settings/machines/a", to("orbit:/settings/machines/:id", account.copy(machines = listOf("a" to false, "b" to false))))
        assertEquals("/settings/workspaces/w-recent", to("orbit:/settings/workspaces/:id"))
        assertNull(to("orbit:/settings/machines/:id", AssistantAccount()))
        assertNull(to("orbit:/settings/workspaces/:id", AssistantAccount()))
        assertNull(to("orbit:/projects/:id"))
        assertNull(to("orbit:/admin/sign-in"))
        assertEquals("/admin/sign-in", to("orbit:/admin/sign-in", account.copy(admin = true)))
        assertEquals("/help/wiki/review-proposals", to("orbit:/help/wiki/review-proposals"))
        assertNull(to("https://example.com/settings"))
    }

    // The conversation

    private fun said(role: String, text: String, at: String) = AssistantMessage(role, text, at)

    @Test fun eachQuestionIsPairedWithItsAnswerOrWhyThereIsNone() {
        val case = shared.obj("exchanges")!!
        val messages = Wire.json.decodeFromJsonElement(ListSerializer(AssistantMessage.serializer()), case["messages"]!!)
        assertEquals(case.objects("exchanges").map { AssistantExchange(it.text("question")!!, emptyList(), it["index"]!!.jsonPrimitive.int, it.text("at")!!,
            it.text("answer")!!, it.text("error"), AssistantCard.of(it["card"])) }, AssistantLogic.exchanges(messages))
    }

    @Test fun aCollectionStandsUnderTheQuestionItWasAskedAfter() {
        val exchanges = AssistantLogic.exchanges(listOf(said("user", "One", "2026-12-30T10:00:00Z"), said("assistant", "a", "2026-12-30T10:01:00Z"),
            said("user", "Two", "2026-12-30T10:05:00Z")))
        fun check(id: String, at: String, state: String = "collected") = AssistantCheck(id, state = state, askedAt = at)
        val checks = listOf(check("first", "2026-12-30T10:02:00Z"), check("gone", "2026-12-30T10:03:00Z", "discarded"), check("second", "2026-12-30T10:05:00Z"))
        assertEquals(listOf("first"), AssistantLogic.checksUnder(checks, exchanges, 0).map { it.id })
        assertEquals(listOf("second"), AssistantLogic.checksUnder(checks, exchanges, 1).map { it.id })
    }

    /** The web's rule: an admin's entry the person has not read is an update; their own reply never is, as its `read` is the admins'. */
    @Test fun thePersonsOwnReplyIsNeverAnUnreadUpdateAndAnAdminsIs() {
        fun entry(sender: Boolean, read: Boolean) = AssistantFeedbackUpdate("1", sender = sender, read = read)
        assertTrue(entry(sender = false, read = false).unread)
        assertFalse(entry(sender = false, read = true).unread)
        assertFalse(entry(sender = true, read = false).unread)
        assertFalse(entry(sender = true, read = true).unread)
    }

    /** `a` an admin's entry, `m` the person's own; in capitals, not read by the other side. */
    private fun report(entries: String) = AssistantFeedback("f1", "sent", updates = entries.mapIndexed { i, c ->
        AssistantFeedbackUpdate("${i + 1}", sender = c.lowercaseChar() == 'm', read = c.isLowerCase()) })

    @Test fun aSentReportsDiscussionRunsOldestFirstWithTheEarlierPartFolded() {
        fun shown(entries: String, fresh: Set<String> = emptySet(), all: Boolean = false) =
            AssistantLogic.updates(report(entries), fresh, all).let { (rows, earlier) -> rows.joinToString(" ") { it.id } + " +$earlier" }
        assertEquals("3 4 +2", shown("aaAA"))
        assertEquals("the newest unread one stands lowest", "4", AssistantLogic.updateToSee(report("aaAA"))?.id)
        assertEquals("1 2 3 4 +0", shown("aaAA", all = true))
        assertEquals("read while on screen, they stay", "3 4 +2", shown("aaaa", setOf("3", "4")))
        assertEquals("only the newest", "4 +3", shown("aaaa"))
        assertEquals("with the reply it answers", "2 3 +1", shown("aMa"))
        assertEquals("the person's own reply, with what it answers", "2 3 +1", shown("aaM"))
        assertEquals("2 3 +1", shown("amA"))
        assertEquals("from the first unread one on", "1 2 3 +0", shown("AMa"))
        assertEquals("1 +0", shown("m"))
        assertNull(AssistantLogic.updateToSee(report("aaM")))
        assertEquals(" +0", shown(""))
    }

    @Test fun aDraftedReplyFoldsAndIsNotAskedAboutOnceSent() {
        val cards = listOf(AssistantReply("p1", "offered"), AssistantReply("p2", "sent"), AssistantReply("p3", "offered"))
        assertEquals(listOf(true, false, false), cards.map { AssistantLogic.foldsReply(it, cards, opened = false) })
        assertFalse(AssistantLogic.foldsReply(cards[0], cards, opened = true))
        val ask = AssistantConversation("q1", replies = cards)
        assertEquals(listOf(true, false), listOf("p1", "p2").map {
            AssistantLogic.asksVerdict(ask, AssistantExchange("Q", emptyList(), 0, "", "A", card = AssistantCard.ReplyFeedback(it)))
        })
    }

    @Test fun aDraftFoldsOnceTheConversationHasALaterCard() {
        val cards = listOf(AssistantFeedback("f1", "offered"), AssistantFeedback("f2", "sent"), AssistantFeedback("f3", "offered"))
        assertEquals("a sent one never folds, nor the newest", listOf(true, false, false), cards.map { AssistantLogic.foldsDraft(it, cards, opened = false) })
        assertFalse(AssistantLogic.foldsDraft(cards[0], cards, opened = true))
    }

    @Test fun anAnswerIsNotAskedAboutUnderASentReport() {
        fun asks(state: String) = AssistantConversation("q1", feedback = listOf(AssistantFeedback("f1", state))).let {
            AssistantLogic.asksVerdict(it, AssistantExchange("Q", emptyList(), 0, "", "A", card = AssistantCard.SendFeedback("f1")))
        }
        assertTrue(asks("offered")); assertFalse(asks("sent"))
        val plain = AssistantExchange("Q", emptyList(), 0, "", "A")
        assertTrue(AssistantLogic.asksVerdict(AssistantConversation("q1"), plain))
        assertFalse("nothing was answered", AssistantLogic.asksVerdict(AssistantConversation("q1"), plain.copy(answer = "")))
    }

    @Test fun aChecksFactsReadAsWords() {
        val facts = Wire.json.parseToJsonElement("""{"signedIn":true,"version":"2.1","freeGb":12,"exists":false,"commit":null}""") as JsonObject
        assertEquals(listOf("signed in: yes", "version: 2.1", "free gb: 12", "exists: no", "commit: unknown"), AssistantLogic.factLines(facts))
        assertEquals(emptyList<String>(), AssistantLogic.factLines(null))
    }

    @Test fun theOfflineMachineIsSuggestedFirst() {
        assertEquals(listOf("How do I add a second machine?", "Which engines can run on a Linux server?", "Why is my session waiting?"),
            AssistantLogic.suggestions(null, en))
        assertEquals(listOf("Why is build-box offline?", "How do I add a second machine?", "Which engines can run on a Linux server?"),
            AssistantLogic.suggestions("build-box", en))
    }

    @Test fun aRowSaysWhenOrHowItEnded() {
        val now = Instant.parse("2026-12-30T12:00:00Z")
        fun says(outcome: String, at: String, l10n: OrbitL10n = en) = AssistantLogic.rowWhen(AssistantRow("a", "q", "Machines", outcome, at), now, l10n, ZoneOffset.UTC)
        assertEquals("10:12", says("answered", "2026-12-30T10:12:00Z"))
        assertEquals("Dec 28", says("answered", "2026-12-28T10:12:00Z"))
        assertEquals("Dec 28, 2025", says("answered", "2025-12-28T10:12:00Z"))
        assertEquals("Did not finish", says("failed", "2026-12-28T10:12:00Z"))
        // A state a newer server adds, and a time that cannot be read.
        assertEquals("10:12", says("archived", "2026-12-30T10:12:00Z"))
        assertEquals("", says("answered", ""))
    }
}
