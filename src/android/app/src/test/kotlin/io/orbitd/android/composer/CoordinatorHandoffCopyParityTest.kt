package io.orbitd.android.composer

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * The handoff's words are board 02's by the catalog key both clients draw: `coordinatorHandoffCopy` and
 * `COORDINATOR_HANDOFF_FAILURE_REASONS` (src/shared/src/coordinator-handoff.ts), read as text, and this app's own source; the note
 * prompt's head is the server's (apiserver coordinator-handoff.ts); board 03's rows are its own words. A missing file fails, never skips.
 */
class CoordinatorHandoffCopyParityTest {
    private val root: File by lazy {
        generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .firstOrNull { File(it, "src/shared/src/coordinator-handoff.ts").isFile }
            .also { assertNotNull("the repository root was not found above the test's working directory", it) }!!
    }
    private val shared by lazy { File(root, "src/shared/src/coordinator-handoff.ts").readText() }
    private fun kotlin(path: String) = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/$path").readText()
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    /** [file] draws [key], which says [english] in English and something else in Chinese. */
    private fun assertDraws(file: String, key: String, english: String) {
        assertTrue("$file does not draw $key", kotlin(file).contains(key.replaceFirstChar(Char::uppercase)))
        assertEquals(key, english, ENGLISH.t(key))
        assertNotEquals("$key has no Chinese", english, zh.t(key))
    }

    @Test fun everyWordIsTheSharedOnesKey() {
        listOf(
            Triple("confirmTitle", Sessions.consoleHandoffConfirmTitle, "Hand over to a new coordinator?"),
            Triple("cancel", Common.cancel, "Cancel"),
            Triple("handOver", Sessions.consoleHandoffHandOver, "Hand over"),
            Triple("badgeHandingOver", Sessions.consoleHandoffBadge, "Handing over"),
            Triple("writing", Sessions.consoleHandoffWriting, "Writing the handoff note"),
            Triple("compacting", Sessions.consoleHandoffCompacting, "Compacting…"),
            Triple("skipNote", Sessions.consoleHandoffSkipNote, "Skip the note"),
            Triple("cancelHandover", Sessions.consoleHandoffCancel, "Cancel handover"),
            Triple("handingOver", Sessions.consoleHandoffHandingOver, "Handing over to a new coordinator…"),
            Triple("noteCardTitle", Sessions.consoleHandoffNoteCard, "Handoff from the previous coordinator"),
            Triple("handedOver", Sessions.consoleHandoffHandedOver, "Handed over to a new coordinator."),
            Triple("openIt", Sessions.consoleHandoffOpenIt, "Open it"),
            Triple("openPrevious", Sessions.consoleHandoffOpenPrevious, "Open previous coordinator"),
            Triple("tryAgain", Sessions.transcriptTryAgain, "Try again"),
            Triple("handOverWithoutNote", Sessions.consoleHandoffWithoutNote, "Hand over without a note"),
            Triple("keepThisCoordinator", Sessions.consoleHandoffKeep, "Keep this coordinator"),
            Triple("successorRowTitle", Sessions.consoleHandoffRunsOn, "New coordinator runs on"),
            Triple("successorKeep", Sessions.consoleHandoffSame, "Same as this one"),
            Triple("successorRowDetail", Sessions.consoleHandoffRunsOnDetail, "Pick another if this one's model or provider has stopped working."),
        ).forEach { (name, key, english) ->
            assertTrue("coordinatorHandoffCopy.$name is not $key", shared.contains("    $name: t('$key'),"))
            // The header's capsule is the reader's; the rest is drawn by the handoff's own file.
            assertDraws(if (name == "badgeHandingOver") "reader/StickyQuestions.kt" else "composer/CoordinatorHandoff.kt", key, english)
        }
    }

    @Test fun theTemplatesAreTheSharedOnes() {
        // The phones' confirm body (`coordinatorHandoffPhoneConfirmBody`, which OrbitKit's `phoneConfirmBody` is pinned to as well).
        assertTrue(shared.contains("t(running ? '${Sessions.consoleHandoffPhoneBodyRunning}' : '${Sessions.consoleHandoffPhoneBody}', { count: waits })"))
        assertEquals("This coordinator writes a handoff note, then the project continues in a new conversation. 2 pending waits move over. Nothing is deleted.",
            CoordinatorHandoffCopy.phoneConfirmBody(2, running = false))
        assertEquals("After the current turn ends, this coordinator writes a handoff note, then the project continues in a new conversation. " +
            "1 pending wait moves over. Nothing is deleted.", CoordinatorHandoffCopy.phoneConfirmBody(1, running = true))
        assertTrue(shared.contains("waitsMovedHere: (count: number) => t('${Sessions.consoleHandoffWaitsMovedHere}', { count }),"))
        assertEquals("1 wait moved here", CoordinatorHandoffCopy.waitsMovedHere(1))
        assertEquals("2 waits moved here", CoordinatorHandoffCopy.waitsMovedHere(2))
        // A refused press: web's toast title is the line's lead.
        assertTrue(shared.contains("refused: t('${Sessions.consoleHandoffRefused}'),"))
        assertEquals("Couldn't hand over: the reason", CoordinatorHandoffCopy.refusal("the reason"))
        for (l10n in listOf(ENGLISH, zh)) assertTrue(CoordinatorHandoffCopy.refusal("the reason", l10n).startsWith(l10n.t(Sessions.consoleHandoffRefused)))
        assertTrue(shared.contains("t('${Sessions.consoleHandoffNotWritten}', { reason: t(COORDINATOR_HANDOFF_FAILURE_REASONS[code]) })"))
        assertEquals("The handoff note wasn't written: the reply was empty.", CoordinatorHandoffCopy.failureSentence("EMPTY_NOTE"))
        assertEquals(zh.t(Sessions.consoleHandoffNotWritten, mapOf("reason" to zh.t(Sessions.consoleHandoffWhyEmptyNote))),
            CoordinatorHandoffCopy.failureSentence("EMPTY_NOTE", zh))
    }

    @Test fun historyBeforeMatchesSharedTemplate() {
        val template = shared.substringAfter("historyBefore:").substringBefore("openPrevious:")
        assertTrue(template.contains("decisions === 0 && merges === 0 ? null : t('${Sessions.consoleHandoffHistoryBefore}', { decisions, merges })"))
        assertEquals("12 decisions and 3 merges before this conversation", CoordinatorHandoffCopy.historyBefore(12, 3))
        assertEquals("1 decision and 1 merge before this conversation", CoordinatorHandoffCopy.historyBefore(1, 1))
        assertEquals(zh.t(Sessions.consoleHandoffHistoryBefore, mapOf("decisions" to 12, "merges" to 3)), CoordinatorHandoffCopy.historyBefore(12, 3, zh))
        assertNull(CoordinatorHandoffCopy.historyBefore(0, 0))
    }

    @Test fun theFailureReasonsTheKindsAndTheSectionsAreTheSharedOnes() {
        fun keys(name: String) = Regex("""(\w+): '([^']*)',""").findAll(shared.substringAfter("export const $name = {").substringBefore("}"))
            .associate { it.groupValues[1] to it.groupValues[2] }
        assertEquals(keys("COORDINATOR_HANDOFF_FAILURE_REASONS"), CoordinatorHandoffCopy.FAILURE_REASONS)
        assertEquals(keys("COORDINATOR_PENDING_WAIT_KIND_LABELS"), CoordinatorHandoffCopy.WAIT_KINDS)
        assertEquals(listOf("SubAgent", "Background job", "Scheduled wakeup", "Wakeup loop"), CoordinatorHandoffCopy.WAIT_KINDS.values.map { ENGLISH.t(it) })
        val sections = shared.substringAfter("COORDINATOR_HANDOFF_SECTIONS = [").substringBefore("]")
        assertEquals(Regex("'([^']*)'").findAll(sections).map { it.groupValues[1] }.toList(), CoordinatorHandoff.SECTIONS)
    }

    /** The shared constant where src/shared holds it (the web task moved it there), the server's literal before that. */
    @Test fun theNotePromptsHeadIsTheServers() {
        val server = File(root, "src/apiserver/src/projects/coordinator-handoff.ts").readText()
        val head = CoordinatorHandoffCopy.NOTE_PROMPT_HEAD
        assertTrue(shared.contains("export const COORDINATOR_HANDOFF_PROMPT_HEAD = '$head';") || server.contains("'$head',"))
        if (shared.contains("COORDINATOR_HANDOFF_PROMPT_HEAD")) {
            assertTrue(shared.contains("export const COORDINATOR_HANDOFF_PROMPT_HEAD = '$head';"))
            assertTrue(server.contains("COORDINATOR_HANDOFF_PROMPT_HEAD,"))
        }
    }

    /** Board 03 (Android 1 and 2), verbatim. */
    @Test fun theDialogsRowsAreBoard03s() {
        listOf(
            Sessions.composerCompact to "Compact",
            Sessions.composerCompactDetail to "Summarize earlier turns and keep going here.",
            Sessions.composerCompactWhileRunning to "Available when this turn ends.",
            Sessions.composerNewCoordinator to "Start a new coordinator",
            Sessions.composerNewCoordinatorDetail to "This one writes a handoff note, then the project continues in a fresh conversation.",
            // Not on board 03; the line web (CONTEXT_ACTIONS_COPY) and OrbitKit (newCoordinatorWhileRunning) show while a turn runs.
            Sessions.composerNewCoordinatorWhileRunning to "Begins after this turn ends: a handoff note, then a fresh conversation.",
        ).forEach { (key, english) -> assertDraws("composer/ComposerUsage.kt", key, english) }
        assertEquals("/compact", CoordinatorHandoffCopy.COMPACT_COMMAND)
    }
}
