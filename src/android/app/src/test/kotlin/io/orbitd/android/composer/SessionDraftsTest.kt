package io.orbitd.android.composer

import org.junit.Assert.*
import org.junit.Test

class SessionDraftsTest {
    @Test fun formatIgnoresEmptyAndWhitespaceDrafts() {
        assertNull(SessionDrafts.format(null))
        assertNull(SessionDrafts.format(""))
        assertNull(SessionDrafts.format("   \n\t  "))
    }

    @Test fun formatFlattensMultilineTextAndPrefersTextOverAttachments() {
        val preview = SessionDrafts.format("  Merge into main\n  to   upgrade  ", listOf("image/png"))
        assertEquals(SessionDraftPreview("Merge into main to upgrade", attachmentOnly = false), preview)
        assertEquals("Draft: Merge into main to upgrade", preview?.hint)
    }

    @Test fun formatSummarizesAttachmentOnlyDrafts() {
        assertEquals(SessionDraftPreview("1 image", attachmentOnly = true), SessionDrafts.format("", listOf("image/jpeg")))
        assertEquals(SessionDraftPreview("2 images", attachmentOnly = true), SessionDrafts.format(" ", listOf("image/png", "image/webp")))
        assertEquals(SessionDraftPreview("1 file", attachmentOnly = true), SessionDrafts.format(null, listOf("application/pdf")))
        assertEquals(SessionDraftPreview("2 files", attachmentOnly = true), SessionDrafts.format(null, listOf("text/plain", "application/json")))
        assertEquals(SessionDraftPreview("2 attachments", attachmentOnly = true), SessionDrafts.format("", listOf("image/png", "application/pdf")))
    }

    @Test fun indexTracksUpdatesAndClearsWhenEmptied() {
        val index = SessionDraftIndex()
        assertTrue(index.update("s1", "Merge into main\nto upgrade"))
        assertFalse(index.update("s1", "Merge into main\nto upgrade"))
        assertEquals(SessionDraftPreview("Merge into main to upgrade", false), index.preview("s1"))

        assertTrue(index.update("s1", "   "))
        assertNull(index.preview("s1"))
        assertFalse(index.update("s1", ""))
    }
}
