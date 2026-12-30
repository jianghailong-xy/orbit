package io.orbitd.android.directory

import io.orbitd.android.cards.NeedsYouLogic
import io.orbitd.android.core.cards.OwnerReview
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.projects.ProjectDone
import io.orbitd.android.projects.StartProjectCopy
import io.orbitd.android.tasks.OwnerConfirmationCopy
import io.orbitd.android.tasks.TaskDetailCopy
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The session line says main's iOS words (A05-6): every catalog key SessionLine.kt says is one OrbitKit's `SessionLine.swift`,
 * `SessionHeader.swift`, `SessionListL10n.swift` or `QueuedCapacity.swift` says. The words the line borrows are held to their owners' Swift declarations. A
 * missing counterpart is a failure, never a skip (ProjectCopyParityTest's rule). */
class SessionLineCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun swift(name: String) = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/$name").readText()
    private val line = swift("SessionLine.swift")
    private val header = swift("SessionHeader.swift")
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    /** The Swift word `name` is the catalog's `projects.key` (its `Words` property renders that key), and this client says the same. */
    private fun assertDeclares(source: String, file: String, name: String, key: String, value: String) {
        assertTrue("$file no longer renders $name from OrbitL10n.Projects.$key",
            Regex("var $name: String \\{ \\w+(\\.t)?\\(OrbitL10n\\.Projects\\.$key\\) \\}").containsMatchIn(source))
        assertEquals(name, OrbitL10n(UiLanguage.EN).t("projects.$key"), value)
        assertTrue(name, zh.t("projects.$key") != value)
    }

    @Test fun everyWordIsASwiftWord() {
        val kotlin = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/directory/SessionLine.kt").readText()
        val keys = Regex("\\b(Sessions|Common)\\.(\\w+)").findAll(kotlin.replace(Regex("^import .*$", RegexOption.MULTILINE), "")).map { it.value }.toSet()
        assertTrue("no keys read from SessionLine.kt", keys.size > 25)
        val said = line + header + swift("SessionListL10n.swift") + swift("QueuedCapacity.swift")
        assertEquals("keys no Swift source of the line says", emptyList<String>(), keys.filter { "OrbitL10n.$it" !in said })
    }

    @Test fun theEnglishStays() {
        assertEquals(listOf("Running…", "Queued", "You", "Orbit", "Running", "Waiting for your reply", "Waiting to resume", "Succeeded", "Finished",
            "On hold", "Retrying", "Disconnected", "Failed", "Interrupted", "Ended", "Waiting for approval"),
            listOf(SessionLineCopy.running, SessionLineCopy.queued, SessionLineCopy.you, SessionLineCopy.orbit, SessionLineCopy.stateRunning,
                SessionLineCopy.waitingForReply, SessionLineCopy.waitingToResume, SessionLineCopy.succeeded, SessionLineCopy.finished,
                SessionLineCopy.onHold, SessionLineCopy.retrying, SessionLineCopy.disconnected, SessionLineCopy.failed, SessionLineCopy.interrupted,
                SessionLineCopy.ended, SessionLineCopy.unnamedWord))
        assertEquals("Running Bash…", SessionLineCopy.runningTool("Bash"))
        assertEquals("You: Fix it", SessionLineCopy.sent("You", "Fix it"))
        assertEquals(listOf("Running Agent", "Running 2 agents"), listOf(1, 2).map { SessionLineCopy.subagentRunning(it) })
        assertEquals(listOf("Running Agent…", "Running 2 agents…"), listOf(1, 2).map { SessionLineCopy.subagentRunningLine(it, " ") })
        assertEquals(listOf("Agent: Deploy…", "Running 2 agents · Deploy…"), listOf(1, 2).map { SessionLineCopy.subagentRunningLine(it, "Deploy") })
        assertEquals(listOf("Background process running", "2 background processes running"), listOf(1, 2).map { SessionLineCopy.bgRunning(it) })
        assertEquals(listOf("Background process running…", "2 background processes running…"), listOf(1, 2).map { SessionLineCopy.bgRunningLine(it) })
    }

    @Test fun theWordsFollowTheLanguage() {
        assertEquals("\u6b63\u5728\u8fd0\u884c Bash\u2026", SessionLineCopy.runningTool("Bash", zh))
        val asked = DirectorySession("s", null, lastUserText = "Fix it")
        assertEquals("${SessionLineCopy.you(zh)}\uff1aFix it", SessionLine.make(asked, live = true, l10n = zh).text)
        assertTrue(SessionLineCopy.you(zh) != SessionLineCopy.you)
        assertTrue(asked.localizedName(zh) != asked.name)
    }

    /** Who has a report under review: OwnerConfirmationReview.swift's `underReviewLine`, over the review bar's words. */
    @Test fun theReviewLineIsItsOwnersSwift() {
        val template = SessionLineCopy.underReviewLine("§").replace(OwnerReview.underReview, "\\(Words(l10n).underReview)")
            .replace("§", "\\(reviewerName(reviewerTitle, l10n: l10n))")
        assertTrue("OwnerConfirmationReview.swift no longer contains \"$template\"", swift("OwnerConfirmationReview.swift").contains("\"$template\""))
        val confirmation = swift("OwnerConfirmation.swift")
        assertDeclares(confirmation, "OwnerConfirmation.swift", "underReview", "confirmReviewUnder", OwnerReview.underReview)
        assertDeclares(confirmation, "OwnerConfirmation.swift", "reviewerFallback", "confirmReviewer", OwnerReview.reviewerFallback)
    }

    /** What waits on you, in its owners' words: `SessionHeader.waitingWord`'s every kind, and the words each kind borrows. */
    @Test fun theWaitingWordsAreTheirOwnersSwiftWords() {
        mapOf("ownerConfirmation" to "OwnerConfirmations.Words(l10n).waitingForConfirmation",
            "ownerItem" to "NeedsYouLogic.oldestItemWord(s.ownerItems, l10n: l10n) ?? unnamedWord",
            "startRequest" to "StartProject.Words(l10n).readyToStart", "doneRequest" to "ProjectDone.Words(l10n).readyToClose",
            "recordAsDone" to "ProjectDone.Words(l10n).recordAsDoneRow",
        ).forEach { (kind, word) -> assertTrue("SessionHeader.waitingWord no longer says $word for .$kind", Regex("case \\.$kind:\\s+return ${Regex.escape(word)}\n").containsMatchIn(header)) }
        assertDeclares(swift("OwnerConfirmation.swift"), "OwnerConfirmation.swift", "waitingForConfirmation", "confirmTaskWaiting", OwnerConfirmationCopy.waitingForConfirmation)
        assertDeclares(swift("StartProject.swift"), "StartProject.swift", "readyToStart", "startReadyToStart", StartProjectCopy.readyToStart)
        val done = swift("ProjectDone.swift")
        assertDeclares(done, "ProjectDone.swift", "readyToClose", "doneReadyToClose", ProjectDone.readyToClose)
        assertDeclares(done, "ProjectDone.swift", "recordAsDoneRow", "doneProjectRecordAsDoneRow", ProjectDone.recordAsDoneRow)
        val swiftNeedsYou = swift("NeedsYou.swift")
        val kotlinNeedsYou = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/cards/NeedsYou.kt").readText()
        mapOf("coordinatorQuestion" to "COORDINATOR_QUESTION", "escalated" to "ESCALATED", "fusePaused" to "FUSE_PAUSED").forEach { (case, kind) ->
            val key = Regex("\"$kind\" -> l10n\\.t\\((Sessions\\.\\w+)\\)").find(kotlinNeedsYou)?.groupValues?.get(1) ?: throw AssertionError("Android has no word for $kind")
            assertTrue("NeedsYou.swift no longer says $key for .$case", Regex("case \\.$case:\\s+return l10n\\.t\\(OrbitL10n\\.$key\\)").containsMatchIn(swiftNeedsYou))
        }
        assertEquals("Escalated to you", NeedsYouLogic.kindWord("ESCALATED"))
    }

    /** Who sent the message the line previews (design §3.5, owner 2026-11-07): the owner's word for no sender, else the sending session's
     * title, or what an untitled one is called. */
    @Test fun theSenderIsNamed() {
        assertEquals(SessionLineCopy.you, SessionLine.sender(null))
        assertEquals("Build the package", SessionLine.sender(SessionMessageFrom("s", " Build the package ")))
        assertEquals(TaskDetailCopy.untitledSession, SessionLine.sender(SessionMessageFrom("s", " ")))
    }

    /** Orbit first on both lines that show a pending message, then the outsider, then the sender: OrbitKit's order. */
    @Test fun orbitIsAskedFirstOnBothLines() {
        // Orbit is the product's name, the same word in both languages, so neither client keeps it in the catalog.
        assertTrue("SessionLine.swift no longer names Orbit", line.contains("static let orbit = \"${SessionLineCopy.orbit}\""))
        assertTrue("SessionLine.swift no longer says a notification's own sentence",
            line.contains("mark.coordinatorDelivery.map(CoordinatorDeliveryCard.sentence)"))
        assertEquals("SessionLine.swift no longer asks Orbit first on both lines that show a pending message", 2,
            Regex("return orbitLine\\(u, s\\.lastUserFromOrbit, l10n: l10n\\) \\?\\? externalLine\\(u, s\\.lastUserFromExternal, l10n: l10n\\) \\?\\? sentLine\\(u, from: s\\.lastUserFrom, l10n: l10n\\)")
                .findAll(line).count())
    }

    /** The line's tones are the Swift's, one for one — and the web's `failed` last, which the Swift gains with its own down-coordinator
     * row (docs/mocks/coordinator-down-project-row). */
    @Test fun theTonesAreTheSwiftsCases() {
        val cases = Regex("case (\\w+)\\s+//").findAll(line.substringAfter("public enum Tone").substringBefore("}")).map { it.groupValues[1] }.toList()
        assertEquals(if ("failed" in cases) cases else cases + "failed", SessionLine.Tone.entries.map { it.name.lowercase() })
        assertTrue("sessionProjects.ts no longer has a 'failed' tone",
            File(root, "src/web/src/lib/sessionProjects.ts").readText().contains("  tone: 'failed' | 'preview'"))
    }
}
