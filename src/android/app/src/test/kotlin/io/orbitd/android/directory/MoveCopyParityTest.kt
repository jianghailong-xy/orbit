package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the Move confirmation says the agent keeps is the same on Android, web and iOS (catalog-key parity). */
class MoveCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/lib/sessionFolders.ts").isFile }
    private val web = File(root, "src/web/src/lib/sessionFolders.ts").readText()
    private val ios = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/SessionWorkspaceMove.swift").readText()

    private fun message(conversation: String, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)) =
        MoveTarget("w2", "site", conversation = conversation)
            .let { MoveCopy.confirmMessage(MoveTargets(targets = listOf(it)), it, "orbit", l10n) }

    @Test fun theConfirmationSaysWhatTheAgentKeeps() {
        val moves = "The conversation moves with it. Your next message continues it in site."
        assertEquals(moves, message("continues"))
        assertEquals("$moves\n\n${MoveCopy.REBUILT}", message("rebuilt"))
        assertEquals("$moves\n\n${MoveCopy.HANDED_OVER}", message("handedOver"))

        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        assertNotEquals(MoveCopy.REBUILT, zh.t(Sessions.folderConfirmSummarized))
        assertNotEquals(MoveCopy.HANDED_OVER, zh.t(Sessions.folderConfirmHandedOver))
        assertTrue(message("rebuilt", zh).contains(zh.t(Sessions.folderConfirmSummarized)))
        assertTrue(message("handedOver", zh).contains(zh.t(Sessions.folderConfirmHandedOver)))
    }

    @Test fun theWordsAreWebsAndIOSs() {
        assertTrue(web.contains("englishT('sessions.folderConfirmSummarized')"))
        assertTrue(web.contains("englishT('sessions.folderConfirmHandedOver')"))
        assertTrue(ios.contains("OrbitL10n.Sessions.folderConfirmSummarized"))
        assertTrue(ios.contains("OrbitL10n.Sessions.folderConfirmHandedOver"))
    }
}
