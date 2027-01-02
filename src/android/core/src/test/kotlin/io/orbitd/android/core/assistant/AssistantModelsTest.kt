package io.orbitd.android.core.assistant

import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The conversation as the server writes it, each card kind, and what a newer server may add. */
class AssistantModelsTest {
    private fun read(json: String) = Wire.decode(json.encodeToByteArray(), AssistantConversation.serializer())
    private fun card(json: String) = AssistantCard.of(Wire.json.parseToJsonElement(json))

    @Test fun aWholeConversationReads() {
        val ask = read("""{"failure":{"objectKind":"session","objectId":"s1","failureKind":"engine.signed-out"},"id":"q1","title":"Why?",
            "page":{"route":"/settings/machines/:id","label":"build-box","errors":["runner.offline"]},"status":"working",
            "messages":[{"role":"user","text":"Why?","at":"2026-12-30T10:00:00Z","attachmentIds":["i1"]},
              {"role":"assistant","text":"Because.","at":"2026-12-30T10:00:05Z","card":{"kind":"change-setting","actionId":"a1"}}],
            "draft":"It is","createdAt":"2026-12-30T10:00:00Z",
            "checks":[{"id":"c1","machineId":"m1","machine":"build-box","state":"collecting","askedAt":"2026-12-30T10:01:00Z","collectedAt":null,
              "results":[{"name":"engine-status","engine":"CLAUDE","label":"Engine status · Claude Code","facts":{"signedIn":true}},
                {"name":"runner-log","label":"Runner log","lines":["a","b"]},{"name":"disk","label":"Disk","refused":"Not on this machine"}]}],
            "actions":[{"id":"a1","kind":"change-setting","state":"approved","title":"Turn on Auto-merge","reason":"You asked.",
              "setting":{"key":"projectAutoMerge","title":"Auto-merge","path":"Projects","link":"orbit-settings:projectAutoMerge","from":false,"to":true},"decidedAt":"2026-12-30T10:02:00Z"},
              {"id":"a2","kind":"resend-message","state":"pending","title":"Send it again","reason":"It stopped.","resend":{"sessionId":"s1","sessionTitle":"Fix login","text":"Go on"},"decidedAt":null}],
            "feedback":[{"id":"f1","state":"sent","feedback":"bug","title":"It broke","report":"**What I did:** x","attachmentIds":[],"receivable":true,
              "sentAt":"2026-12-30T10:03:00Z","status":"planned","updates":[{"id":"u1","note":"Next week","status":"planned","by":"Sam","agent":false,"at":"2026-12-30T10:04:00Z","read":false},
                {"id":"r1","note":"Thanks","status":null,"sender":true,"by":"Dana","agent":false,"at":"2026-12-30T10:05:00Z","read":false}]}],
            "replies":[{"id":"p1","state":"offered","note":"It works","report":null,"choices":[{"askId":"q2","feedbackId":"f1","title":"It broke","status":"planned"},{"title":"no ids"}],"sentAt":null}]}""")
        assertTrue(ask.working && ask.collecting)
        assertEquals("build-box", ask.page?.label)
        assertEquals("engine.signed-out", ask.failure?.failureKind)
        assertEquals(listOf("i1"), ask.messages[0].attachmentIds)
        assertEquals(listOf(null, listOf("a", "b"), null), ask.checks[0].results.map { it.lines.ifEmpty { null } })
        assertEquals("Not on this machine", ask.checks[0].results[2].refused)
        assertEquals(JsonPrimitive(true), ask.actions[0].setting?.to)
        assertEquals("Go on", ask.actions[1].resend?.text)
        assertEquals(listOf(true, false), ask.feedback[0].updates.map { it.unread })
        assertEquals(listOf("q2"), ask.replies[0].choices.map { it.askId })
        val exchange = AssistantLogic.exchanges(ask.messages).single()
        assertEquals("a1", AssistantLogic.actionUnder(ask, exchange)?.id)
        assertNull(AssistantLogic.feedbackUnder(ask, exchange))
    }

    @Test fun eachCardKindReads() {
        assertEquals(AssistantCard.CheckMachine(AssistantCheckOffer("m1", "build-box",
            listOf(AssistantCheckItem("runner-log", null, null, "Runner log", "Last 200 lines", true)), "offline")),
            card("""{"kind":"check-machine","offer":{"machineId":"m1","machine":"build-box","unavailable":"offline",
                "items":[{"name":"runner-log","label":"Runner log","note":"Last 200 lines","selected":true}]}}"""))
        assertEquals(AssistantCard.CopyCommand("Run it there", "orbit doctor", "It only reads"),
            card("""{"kind":"copy-command","title":"Run it there","command":"orbit doctor","note":"It only reads"}"""))
        assertEquals(AssistantCard.SendFeedback("f1"), card("""{"kind":"send-feedback","feedbackId":"f1","feedback":"bug","title":"t","report":"r"}"""))
        assertEquals(AssistantCard.ReplyFeedback("p1"), card("""{"kind":"reply-feedback","replyId":"p1","feedbackId":null,"note":"n"}"""))
        assertEquals(AssistantCard.Change("a1"), card("""{"kind":"change-setting","actionId":"a1"}"""))
        assertEquals(AssistantCard.Change("a2"), card("""{"kind":"resend-message","actionId":"a2"}"""))
        assertNull(AssistantCard.of(null))
        assertNull(card("null"))
    }

    @Test fun anUnknownOrBrokenCardLeavesTheAnswerStanding() {
        for (card in listOf("""{"kind":"book-a-flight","to":"Oslo"}""", """{"kind":"check-machine","offer":7}""", """"words"""", "{}")) {
            val ask = read("""{"id":"q1","messages":[{"role":"user","text":"Q","at":"1"},{"role":"assistant","text":"Still here","at":"2","card":$card}]}""")
            val exchange = AssistantLogic.exchanges(ask.messages).single()
            assertEquals("Still here", exchange.answer)
            assertEquals(AssistantCard.Unknown, exchange.card)
            assertNull(AssistantLogic.actionUnder(ask, exchange))
        }
    }

    @Test fun aRowThisBuildCannotReadCostsThatRowOnly() {
        val ask = read("""{"id":"q1","status":"paused","actions":[{"id":7,"state":{}},{"id":"a1","state":"pending","kind":"rename-session","title":"Rename it"}],
            "checks":"none","feedback":[null],"messages":[{"role":"user","text":"One","at":"1"},{"role":["x"]},{"role":"user","text":"Two","at":"2"}]}""")
        assertEquals(listOf("a1"), ask.actions.map { it.id })
        // A change of a kind this build has no words for is never offered for a press.
        assertFalse(ask.actions.single().shown)
        assertTrue(ask.checks.isEmpty() && ask.feedback.isEmpty() && !ask.working)
        // The message that could not be read keeps its place: an answer's vote names it by place.
        assertEquals(listOf(0, 2), AssistantLogic.exchanges(ask.messages).map { it.index })
    }
}
