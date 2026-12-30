package io.orbitd.android.core.assistant

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.protocol.Wire
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The answer parser and the link rules on the web's own cases (src/web/src/lib/help/helpAsk.test.ts, helpContent.test.ts). */
class AssistantLogicTest {
    private val en = OrbitL10n(UiLanguage.EN)

    // parseAnswer

    @Test fun aSourceListWithoutAHeadingClosesTheAnswer() {
        val parsed = AssistantLogic.parseAnswer("It sleeps [1].\n\n[1] [A machine shows Offline](orbit:/help/machines-and-engines/a-machine-shows-offline)")
        assertEquals(listOf(AssistantSource(1, "A machine shows Offline", "/help/machines-and-engines/a-machine-shows-offline")), parsed.sources)
        assertEquals("It sleeps [1](cite:1).", parsed.body)
    }

    @Test fun aNumberNoSourceNamesStaysAsItWas() {
        val parsed = AssistantLogic.parseAnswer("I don't know: the articles do not say [3].")
        assertEquals(emptyList<AssistantSource>(), parsed.sources)
        assertEquals("I don't know: the articles do not say [3].", parsed.body)
    }

    @Test fun eachInAppLinkIsOneButtonAndKeepsItsWords() {
        val parsed = AssistantLogic.parseAnswer("Open [build-box](orbit:/settings/machines/r1), then [build-box](orbit:/settings/machines/r1) again. See https://x.test.")
        assertEquals(listOf(AssistantLinkButton("build-box", "orbit:/settings/machines/r1")), parsed.buttons)
        assertEquals("Open build-box, then build-box again. See https://x.test.", parsed.body)
    }

    @Test fun aLineOfInAppLinksAloneBecomesTheButtons() {
        val parsed = AssistantLogic.parseAnswer("It sleeps.\n\n[Open build-box](orbit:/settings/machines/r1) · [Register a machine](orbit:/settings/machines/new)\n\nThat is all.")
        assertEquals(listOf("Open build-box", "Register a machine"), parsed.buttons.map { it.label })
        assertEquals("It sleeps.\n\nThat is all.", parsed.body)
    }

    @Test fun twoNumbersTogetherAreTwoCitations() {
        val parsed = AssistantLogic.parseAnswer("Run orbit doctor [1][2].\n\nSources:\n[1] [A](orbit:/help/x/a)\n[2] [B](orbit:/help/x/b)")
        assertEquals("Run orbit doctor [1](cite:1) [2](cite:2).", parsed.body)
    }

    @Test fun aBoldHeadingAndAListMarkerRead() {
        val parsed = AssistantLogic.parseAnswer("Yes [1].\n\n**Sources:**\n- [1] [Connect a model](orbit:/help/get-started/connect-a-model)")
        assertEquals(listOf("/help/get-started/connect-a-model"), parsed.sources.map { it.path })
        assertEquals("Yes [1](cite:1).", parsed.body)
    }

    @Test fun aChineseHeadingReads() {
        val parsed = AssistantLogic.parseAnswer("机器已离线 [1]。\n\n参考来源：\n[1] [机器显示为离线](orbit:/help/machines-and-engines/machine-offline)")
        assertEquals(listOf(AssistantSource(1, "机器显示为离线", "/help/machines-and-engines/machine-offline")), parsed.sources)
        assertEquals("机器已离线 [1](cite:1)。", parsed.body)
    }

    // parseDraft

    @Test fun aDraftShowsNothingHalfWrittenAtAnyPointAndOnlyAddsWords() {
        val answer = "It is **offline** [1]. [Open build-box](orbit:/settings/machines/m1) and check.\n\nSources:\n[1] [A machine shows Offline](orbit:/help/machines-and-engines/machine-offline)"
        var before = ""
        for (end in 1..answer.length) {
            val draft = AssistantLogic.parseDraft(answer.take(end))
            assertFalse(draft.body, Regex("""[\[\]]|orbit:|Sources|machine-offline""").containsMatchIn(draft.body.replace("[1](cite:1)", "")))
            assertTrue(draft.sources.isEmpty() && draft.buttons.isEmpty())
            assertTrue("$before → ${draft.body}", draft.body.startsWith(before.trimEnd()))
            before = draft.body
        }
        assertEquals("It is **offline** [1](cite:1). Open build-box and check.", before)
    }

    @Test fun aDraftHoldsBackAChineseHeading() {
        assertEquals("机器离线。", AssistantLogic.parseDraft("机器离线。\n\n参考来").body)
    }

    @Test fun onlyACitationLinkHasASourceNumber() {
        assertEquals(12, AssistantLogic.citation("cite:12"))
        assertNull(AssistantLogic.citation("https://x.test"))
        assertNull(AssistantLogic.citation("cite:x"))
    }

    // resolveLink

    private val account = AssistantAccount(machines = listOf("m-online" to false, "m-offline" to true), workspaces = listOf("w-recent", "w-old"))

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

    private fun said(role: String, text: String, at: String, error: String? = null, card: String? = null) =
        AssistantMessage(role, text, at, error, card = card?.let { Wire.json.parseToJsonElement(it) })

    @Test fun eachQuestionIsPairedWithItsAnswerOrWhyThereIsNone() {
        val exchanges = AssistantLogic.exchanges(listOf(
            said("user", "First?", "1"), said("assistant", "First answer", "1", card = """{"kind":"change-setting","actionId":"a1"}"""),
            said("user", "Second?", "2"), said("assistant", "", "2", error = "DeepSeek answered 503. Ask again in a moment."),
            said("user", "Third?", "3"),
        ))
        assertEquals(listOf(
            AssistantExchange("First?", emptyList(), 0, "1", "First answer", null, AssistantCard.Change("a1")),
            AssistantExchange("Second?", emptyList(), 2, "2", "", "DeepSeek answered 503. Ask again in a moment."),
            AssistantExchange("Third?", emptyList(), 4, "3"),
        ), exchanges)
    }

    @Test fun aCollectionStandsUnderTheQuestionItWasAskedAfter() {
        val exchanges = AssistantLogic.exchanges(listOf(said("user", "One", "2026-12-30T10:00:00Z"), said("assistant", "a", "2026-12-30T10:01:00Z"),
            said("user", "Two", "2026-12-30T10:05:00Z")))
        fun check(id: String, at: String, state: String = "collected") = AssistantCheck(id, state = state, askedAt = at)
        val checks = listOf(check("first", "2026-12-30T10:02:00Z"), check("gone", "2026-12-30T10:03:00Z", "discarded"), check("second", "2026-12-30T10:05:00Z"))
        assertEquals(listOf("first"), AssistantLogic.checksUnder(checks, exchanges, 0).map { it.id })
        assertEquals(listOf("second"), AssistantLogic.checksUnder(checks, exchanges, 1).map { it.id })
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

    @Test fun aRowSaysWhenWhereAndHowItEnded() {
        val now = Instant.parse("2026-12-30T12:00:00Z")
        fun line(row: AssistantRow, l10n: OrbitL10n = en) = AssistantLogic.rowLine(row, now, l10n, ZoneOffset.UTC)
        assertEquals("Today 10:12 · from Machines · answered", line(AssistantRow("a", "q", "Machines", "answered", "2026-12-30T10:12:00Z")))
        assertEquals("Dec 28, 2026 · did not finish", line(AssistantRow("a", "q", null, "failed", "2026-12-28T10:12:00Z")))
        assertEquals("Today 10:12 · sent to Sam", line(AssistantRow("a", "q", null, "with-admin", "2026-12-30T10:12:00Z", "Sam")))
        // A state a newer server adds, and a time that cannot be read.
        assertEquals("answered", line(AssistantRow("a", "q", null, "archived", "")))
    }
}
