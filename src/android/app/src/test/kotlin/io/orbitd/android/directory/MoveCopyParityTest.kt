package io.orbitd.android.directory

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the Move confirmation says the agent keeps is the same on Android, web and iOS. */
class MoveCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/lib/sessionFolders.ts").isFile }
    private val web = File(root, "src/web/src/lib/sessionFolders.ts").readText()
    private val ios = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/SessionWorkspaceMove.swift").readText()

    private fun message(conversation: String) = MoveTarget("w2", "site", conversation = conversation)
        .let { MoveCopy.confirmMessage(MoveTargets(targets = listOf(it)), it, "orbit") }

    @Test fun theConfirmationSaysWhatTheAgentKeeps() {
        val moves = "The conversation moves with it. Your next message continues it in site."
        assertEquals(moves, message("continues"))
        assertEquals("$moves\n\n${MoveCopy.REBUILT}", message("rebuilt"))
        assertEquals("$moves\n\n${MoveCopy.HANDED_OVER}", message("handedOver"))
    }

    @Test fun theWordsAreWebsAndIOSs() {
        assertTrue(web.contains("export const MOVE_REBUILT =\n  '${MoveCopy.REBUILT}';"))
        assertTrue(web.contains("export const MOVE_HANDED_OVER =\n  '${MoveCopy.HANDED_OVER}';"))
        assertTrue(ios.contains("static let rebuilt = \"${MoveCopy.REBUILT}\""))
        assertTrue(ios.contains("static let handedOver = \"${MoveCopy.HANDED_OVER}\""))
    }
}
