package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The list's words are iOS's: every catalog key [SessionListCopy] says is one the Swift sources of the same list say. A missing
 * counterpart is a failure, never a skip (ProjectCopyParityTest's rule). */
class SessionListCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)
    private fun views(name: String) = File(root, "src/macos/OrbitApp/Sources/OrbitApp/Views/$name").readText()
    private fun app(name: String) = File(root, "src/macos/OrbitApp/Sources/OrbitApp/$name").readText()
    private fun kit(name: String) = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/$name").readText()

    @Test fun everyWordIsASwiftWord() {
        val swift = listOf("AgentsView", "AgentIdentity", "CompactShell", "SessionFolderPage", "SessionCoordinatorBadge", "SessionListSearch")
            .joinToString("\n") { views("$it.swift") } + app("AgentsModel.swift") +
            listOf("SessionFolderCopy", "SessionMove", "SessionListL10n").joinToString("\n") { kit("$it.swift") }
        val says = Regex("\\b(?:OrbitL10n\\.(Sessions|Common)|K)\\.(\\w+)").findAll(swift).map { "${it.groupValues[1].ifEmpty { "Sessions" }}.${it.groupValues[2]}" }.toSet()
        val page = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/directory/SessionListPage.kt").readText()
        val copy = page.substringAfter("internal object SessionListCopy {").substringBefore("\n}")
        val keys = Regex("\\b(Sessions|Common)\\.(\\w+)").findAll(copy).map { it.value }.toSet()
        assertTrue("no keys read from SessionListCopy", keys.size > 30)
        assertEquals("keys no Swift source of the list says", emptySet<String>(), keys - says - androidOnly)
    }

    /** Words the Swift says elsewhere (the clock on a folder of queued sessions is `QueuedCapacity.waitingMarkHint`'s), or
     * otherwise: an empty Open list, "No sessions yet" there. */
    private val androidOnly = setOf("Sessions.folderHeldByFullRunner", "Sessions.listNoneOpen")

    @Test fun theEnglishStays() {
        assertEquals("Filter by Tag", SessionListCopy.FILTER_BY_TAG)
        assertEquals("Offline · Tap to retry", SessionListCopy.OFFLINE_RETRY)
        assertEquals("Session scope, Open", SessionListCopy.scope(SessionView.OPEN))
        assertEquals("Start a new session with Alpha", SessionListCopy.startSession("Alpha"))
        assertEquals("Start a new session in Research", SessionListCopy.startSessionIn("Research"))
        assertEquals(listOf("No open sessions", "No completed sessions", "No trash sessions"), SessionView.entries.map { SessionListCopy.noSessions(it) })
        assertEquals("Folder view, filters and actions, Completed", SessionListCopy.folderMenu(SessionView.COMPLETED))
        assertEquals("Nothing in this folder", SessionListCopy.folderEmpty(SessionView.OPEN, null))
        assertEquals("No completed sessions in this folder", SessionListCopy.folderEmpty(SessionView.COMPLETED, null))
        assertEquals("No completed sessions tagged \u201CBug\u201D in this folder", SessionListCopy.folderEmpty(SessionView.COMPLETED, "Bug"))
        assertEquals("No sessions tagged \u201CBug\u201D in this folder", SessionListCopy.folderEmpty(SessionView.OPEN, "Bug"))
        assertEquals("3 sessions", SessionListCopy.folderSessions(3))
        assertEquals(listOf("1 session waiting for a free slot", "2 sessions waiting for a free slot"), listOf(1, 2).map { SessionListCopy.heldByFullRunner(it) })
    }

    @Test fun theWordsFollowTheLanguage() {
        assertEquals("\u6309\u6807\u7b7e\u7b5b\u9009", SessionListCopy.FILTER_BY_TAG(zh))
        assertEquals(SessionView.entries.map { it.label }, SessionView.entries.map { it.localizedLabel(OrbitL10n(UiLanguage.EN)) })
        (recencyTitles + listOf("Needs you", "Working")).forEach { title ->
            assertEquals(title, sectionTitle(title, OrbitL10n(UiLanguage.EN)))
            assertTrue("$title has no translation", sectionTitle(title, zh) != title)
        }
        assertEquals("a tag's name stays itself", "Release", sectionTitle("Release", zh))
    }
}
