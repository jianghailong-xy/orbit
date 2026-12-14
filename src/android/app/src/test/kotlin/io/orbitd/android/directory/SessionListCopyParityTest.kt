package io.orbitd.android.directory

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The list's words are iOS's, byte for byte: every constant of [SessionListCopy] is a literal of the Swift it was ported from, and every
 * built one is a Swift interpolation. A missing counterpart is a failure, never a skip (ProjectCopyParityTest's rule). */
class SessionListCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun views(name: String) = File(root, "src/macos/OrbitApp/Sources/OrbitApp/Views/$name").readText()
    private fun app(name: String) = File(root, "src/macos/OrbitApp/Sources/OrbitApp/$name").readText()
    private fun kit(name: String) = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/$name").readText()

    @Test fun everyWordIsASwiftLiteral() {
        val agents = views("AgentsView.swift")
        val identity = views("AgentIdentity.swift")
        val shell = views("CompactShell.swift")
        val folder = views("SessionFolderPage.swift")
        val held = mapOf(
            SessionListCopy.FILTER_BY_TAG to agents, SessionListCopy.GROUP_BY_TAG to agents, SessionListCopy.ALL_TAGS to agents,
            SessionListCopy.SETTINGS to agents, SessionListCopy.LOADING to agents, SessionListCopy.UNTAGGED to agents,
            SessionListCopy.UPDATING to identity, SessionListCopy.LOADING_SESSIONS to identity, SessionListCopy.CONNECTING to identity,
            SessionListCopy.OFFLINE_RETRY to identity, SessionListCopy.OFFLINE_LABEL to identity, SessionListCopy.OFFLINE_HINT to identity,
            SessionListCopy.PINNED_SHOWS to agents, SessionListCopy.PINNED_HIDES to agents, SessionListCopy.WORKSPACES_FAILED to agents,
            SessionListCopy.NEEDS_YOU_SHOWS to agents, SessionListCopy.NEEDS_YOU_HIDES to agents,
            SessionListCopy.REQUEST_FAILED to agents, SessionListCopy.RETRY to agents,
            SessionListCopy.SESSION_EXPIRED to app("AgentsModel.swift"),
            SessionListCopy.UNREACHABLE to shell, SessionListCopy.UNREACHABLE_DETAIL to shell,
            SessionListCopy.FOLDER_EMPTY to folder,
            SessionListCopy.FOLDER_RENAME to kit("SessionFolderCopy.swift"), SessionListCopy.FOLDER_DELETE to kit("SessionFolderCopy.swift"),
            SessionListCopy.FOLDER_TRASH_LEAVES to kit("SessionFolderCopy.swift"),
            // A folder's running words are the session rows' (the folder page reads them inside its own line).
            SessionListCopy.FOLDER_RUNNING to agents,
            SessionListCopy.COORDINATOR to views("SessionCoordinatorBadge.swift"), SessionListCopy.COORDINATOR_LABEL to views("SessionCoordinatorBadge.swift"),
            SessionListCopy.NEW_FOLDER to kit("SessionMove.swift"), SessionListCopy.SEARCH to views("SessionListSearch.swift"),
        )
        held.forEach { (words, source) -> assertTrue("no Swift literal says \"$words\"", source.contains("\"$words\"")) }
        // A word added to the object and not above fails.
        val declared = SessionListCopy::class.java.declaredFields.filter { it.type == String::class.java }
            .map { it.isAccessible = true; it.get(null) as String }.toSet()
        assertEquals(declared, held.keys)
    }

    @Test fun everyBuiltLineIsOneSwiftInterpolation() {
        val agents = views("AgentsView.swift")
        val folder = views("SessionFolderPage.swift")
        assertEquals("Session scope, Open", SessionListCopy.scope(SessionView.OPEN))
        assertTrue(agents.contains("\"Session scope, \\(view.title)\""))
        assertEquals("Start a new session with Alpha", SessionListCopy.startSession("Alpha"))
        assertTrue(agents.contains("\"Start a new session with \\(agent.name)\""))
        assertEquals("Start a new session in Research", SessionListCopy.startSessionIn("Research"))
        assertTrue(folder.contains("\"Start a new session in \\(titleText)\""))
        assertEquals("No completed sessions", SessionListCopy.noSessions(SessionView.COMPLETED))
        assertTrue(agents.contains("\"No \\(view.title.lowercased()) sessions\""))
        assertEquals("Folder view, filters and actions, Completed", SessionListCopy.folderMenu(SessionView.COMPLETED))
        assertTrue(folder.contains("\"Folder view, filters and actions, \\(view.title)\""))
        assertEquals("Nothing in this folder", SessionListCopy.folderEmpty(SessionView.OPEN, null))
        assertEquals("No completed sessions in this folder", SessionListCopy.folderEmpty(SessionView.COMPLETED, null))
        assertTrue(folder.contains("\"No \\(kind)sessions in this folder\""))
        assertEquals("No completed sessions tagged \u201CBug\u201D in this folder", SessionListCopy.folderEmpty(SessionView.COMPLETED, "Bug"))
        assertEquals("No sessions tagged \u201CBug\u201D in this folder", SessionListCopy.folderEmpty(SessionView.OPEN, "Bug"))
        assertTrue(folder.contains("\"No \\(kind)sessions tagged \\u{201C}\\(tag.name)\\u{201D} in this folder\""))
        assertTrue(folder.contains("\"\\(view.title.lowercased()) \""))
        assertEquals("3 sessions", SessionListCopy.folderSessions(3))
        assertTrue(folder.contains("\\(sessionCount) sessions\\(waitingWords)\""))
    }
}
