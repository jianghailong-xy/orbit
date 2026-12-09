package io.orbitd.android.core.schedule

import io.orbitd.android.core.protocol.Wire
import java.io.File
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** The Scheduled page chat's payloads, words and rules (OrbitKit ScheduledChatPayloadTests, ScheduledChatLogicTests, ScheduledChatCopyParityTests). */
class ScheduledChatTest {
    private fun fixture(name: String): ByteArray = javaClass.getResourceAsStream("/scheduled-chat/$name")!!.readBytes()
    private fun repoFile(relative: String): String {
        val file = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, relative) }.firstOrNull { it.isFile }
            ?: throw AssertionError("$relative was not found above ${File("").absolutePath}: if it moved, move this check with it.")
        return file.readText()
    }
    private val same: (String, String) -> Boolean = { a, b -> a == b }

    private fun schedule(id: String, title: String, state: String = "ACTIVE") = ScheduleView(id = id, title = title, rule = ScheduleRule.Daily("06:00"),
        timezone = "UTC", workspaceId = "w", state = state)

    // MARK: the real server's answers

    @Test fun theOpenChatAndOrbitsOpeningDecodeFromTheRealAnswer() {
        val read = Wire.decode(fixture("get-schedules-chat.json"), SchedulePageChatResponse.serializer())
        assertEquals("354zfIXDCMY10mXloUYjO", read.sessionId)
        assertEquals("You have 4 scheduled tasks: 2 active, 2 paused, none failing.", read.opening.summary)
        assertTrue(read.opening.nextText!!.startsWith("Next: "))
        assertEquals(3, read.opening.examples.size)
        assertTrue(read.opening.closing.isNotEmpty())
    }

    @Test fun anOlderServersAnswerWithFieldsMissingDecodesToEmpty() {
        val read = Wire.decode("""{"opening":{"summary":"You have no scheduled tasks yet."}}""".encodeToByteArray(), SchedulePageChatResponse.serializer())
        assertNull(read.sessionId)
        assertEquals(emptyList<String>(), read.opening.examples)
    }

    @Test fun theFirstMessagesAnswerDecodes() {
        val answer = Wire.decode(fixture("post-schedules-chat.json"), SchedulePageChatOpenAnswer.serializer())
        assertTrue(answer.sessionId.isNotEmpty())
    }

    @Test fun thePageChatIsTheOpenRowWhoseChatOriginIsScheduleChat() {
        val rows = Wire.json.parseToJsonElement(fixture("session-rows.json").decodeToString()).jsonArray
        val origins = rows.map { it.jsonObject["chatOrigin"]?.jsonPrimitive?.contentOrNull }
        assertEquals("exactly the page chat carries the origin", 1, origins.count { ScheduledChatLogic.isScheduledChat(it) })
    }

    @Test fun theSchedulesListDecodesForTheCardTitles() {
        val views = ScheduleListResponse.parse(Wire.json.parseToJsonElement(fixture("get-schedules.json").decodeToString()))!!.schedules
        assertEquals(4, views.size)
        assertTrue(views.all { it.title.isNotEmpty() })
    }

    // MARK: Run now (design §4.6)

    @Test fun anOfferNamesEachScheduleOncePerAnswerInTheOrderSaid() {
        val text = "Done. [Run now](orbit-run-now:a1) and [Run now](orbit-run-now:b2) and again [Run now](orbit-run-now:a1)"
        assertEquals(listOf("a1", "b2"), ScheduledChatLogic.offeredIds(text))
    }

    @Test fun aCardIsDrawnOnlyInAScheduledChat() {
        val list = listOf(schedule("a1", "Dev-box check"))
        val text = "[Run now](orbit-run-now:a1)"
        assertEquals(listOf(RunNowCard("a1", "Dev-box check")), ScheduledChatLogic.runNowCards(text, "SCHEDULE_CHAT", list, same))
        assertEquals(emptyList<RunNowCard>(), ScheduledChatLogic.runNowCards(text, null, list, same))
        assertEquals(emptyList<RunNowCard>(), ScheduledChatLogic.runNowCards(text, "WIKI_CHAT", list, same))
    }

    @Test fun aCardIsDrawnOnlyForAnIdInTheCurrentScheduleList() {
        val list = listOf(schedule("a1", "Laptop sync"))
        assertEquals(emptyList<RunNowCard>(), ScheduledChatLogic.runNowCards("[Run now](orbit-run-now:zzz)", "SCHEDULE_CHAT", list, same))
    }

    @Test fun aCardIsNeverDrawnForAnEndedSchedule() {
        val list = listOf(schedule("a1", "Laptop sync", state = "ENDED"))
        assertEquals(emptyList<RunNowCard>(), ScheduledChatLogic.runNowCards("[Run now](orbit-run-now:a1)", "SCHEDULE_CHAT", list, same))
    }

    @Test fun theCardIsLabelledWithTheServersTitleNotTheAgentsWords() {
        val list = listOf(schedule("a1", "Laptop sync"))
        val card = ScheduledChatLogic.runNowCards("[Delete everything](orbit-run-now:a1)", "SCHEDULE_CHAT", list, same).single()
        assertEquals("Laptop sync", card.title)
    }

    @Test fun theLinkIsTakenOutWhereItsCardStandsSoTheOfferReadsOnce() {
        val text = "Here you go.\n\n[Run now](orbit-run-now:a1)\n\nAnything else?"
        assertEquals("Here you go.\n\nAnything else?", ScheduledChatLogic.withoutDrawnOffers(text, listOf("a1"), same))
    }

    @Test fun aLinkNoCardIsDrawnForStaysInTheText() {
        val text = "Try [Run now](orbit-run-now:zzz)"
        assertEquals(text, ScheduledChatLogic.withoutDrawnOffers(text, listOf("a1"), same))
        assertEquals(text, ScheduledChatLogic.withoutDrawnOffers(text, emptyList(), same))
    }

    // MARK: the chat's rules

    @Test fun theButtonOpensTheChatWithACardWaitingElseTheOpenOneElseTheNewestElseANewChat() {
        fun row(id: String, needs: Int = 0, open: Boolean = true, completed: Boolean = false) = ScheduledChatRow(id, "t", open, completed, false, needs, "")
        assertEquals("b", ScheduledChatLogic.toOpen(listOf(row("a"), row("b", needs = 1)), "a"))
        assertEquals("open", ScheduledChatLogic.toOpen(listOf(row("a"), row("b")), "open"))
        assertEquals("a", ScheduledChatLogic.toOpen(listOf(row("a"), row("b")), null))
        assertNull("a completed chat is not continued", ScheduledChatLogic.toOpen(listOf(row("a", completed = true)), null))
        assertNull(ScheduledChatLogic.toOpen(emptyList(), null))
    }

    @Test fun runsInStartsOnThePagesWorkspaceFilterElseTheFirstNeverTheLastUsed() {
        val choices = listOf("w1", "w2", "w3")
        assertEquals("w2", ScheduledChatLogic.defaultWorkspace("w2", choices, { it }, same))
        assertEquals("w1", ScheduledChatLogic.defaultWorkspace(null, choices, { it }, same))
        assertEquals("w1", ScheduledChatLogic.defaultWorkspace("gone", choices, { it }, same))
        assertNull(ScheduledChatLogic.defaultWorkspace(null, emptyList<String>(), { it }, same))
    }

    @Test fun aMessageCarriesTheFilterAndTheChipAsIdsAndNothingWhenItHasNeither() {
        assertNull(ScheduledChatLogic.context(null, null))
        assertNull(ScheduledChatLogic.turnContext(null))
        val turn = ScheduledChatLogic.turnContext(ScheduledChatLogic.context("w1", "s1"))!!
        assertEquals("""{"context":{"scheduleFilter":"w1","scheduleId":"s1"}}""", turn.toString())
        assertEquals("""{"context":{"scheduleId":"s1"}}""", ScheduledChatLogic.turnContext(ScheduledChatLogic.context(null, "s1")).toString())
    }

    @Test fun theFirstMessageGoesAsTextAndWorkspaceAlone() {
        assertEquals("""{"text":"Pause everything","workspaceId":"w1"}""", ScheduledChatLogic.createBody("Pause everything", "w1").toString())
    }

    @Test fun aSessionRowCarriesTheFromScheduledTagOnlyForAPageChat() {
        assertEquals("From Scheduled", ScheduledChatLogic.originTag("SCHEDULE_CHAT"))
        assertNull(ScheduledChatLogic.originTag(null))
    }

    // MARK: the words, held to the web's

    @Test fun everyWebStringIsMirroredWordForWord() {
        val source = repoFile("src/web/src/lib/scheduledChat.ts")
        val web = Regex("""export const (SCHEDULED_CHAT_[A-Z_]+) = '((?:[^'\\]|\\.)*)';""").findAll(source)
            .associate { it.groupValues[1] to it.groupValues[2].replace("\\'", "'") }
        assertTrue("scheduledChat.ts's strings were read", web.isNotEmpty())
        for ((name, value) in web) assertEquals("$name differs from the web, or is missing from ScheduledChatCopy.web", value, ScheduledChatCopy.web[name])
        for (name in ScheduledChatCopy.web.keys) assertTrue("ScheduledChatCopy.web names $name, which the web no longer exports", name in web)
    }

    @Test fun runNowsWordsAreTheWebsAndTheOfferIsTheLinkTheServersNoteTellsTheAgentToWrite() {
        val extras = repoFile("src/web/src/components/ScheduleChatExtras.tsx")
        for ((key, value) in ScheduledChatCopy.runNowWeb) assertTrue("RUN_NOW_COPY.$key = '$value'", extras.contains("$key: '$value'"))
        val shared = repoFile("src/shared/src/schedule.ts")
        assertTrue(shared.contains("fromScheduled: '${ScheduledChatCopy.FROM_SCHEDULED}'"))
        assertTrue(repoFile("src/apiserver/src/schedules/schedule-page-chat-note.ts").contains("[Run now](${ScheduledChatLogic.RUN_NOW_SCHEME}:"))
    }
}
