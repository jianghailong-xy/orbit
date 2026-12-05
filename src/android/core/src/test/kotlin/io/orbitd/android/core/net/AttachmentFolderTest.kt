package io.orbitd.android.core.net

import org.junit.Assert.*
import org.junit.Test

/**
 * A reply's link to a folder bundle: how the card reads the route's answer — pictures for the
 * grid, other and expired files as rows, eight pictures before "Show all". Mirrors web's
 * Transcript.attachmentFolder.test.tsx and OrbitKit's AttachmentFolderTests.
 */
class AttachmentFolderTest {

    private fun picture(id: String, expiredAt: String? = null) =
        AttachmentFolderFile(id, "${id.padStart(2, '0')}-page.png", "image/png", 100, expiredAt)

    /** The web test's bundle: ten screenshots and a console log. */
    private val shots = AttachmentFolder("shots", name = "sbs-live", label = "before vs after",
        files = (0 until 10).map { picture("p$it") } +
            AttachmentFolderFile("log", "console.json", "application/json", 50))

    @Test fun theGridSplitsPicturesFromRows() {
        assertEquals((0 until 10).map { "p$it" }, shots.pictures.map { it.id })
        assertEquals(listOf("console.json"), shots.others.map { it.path })
        assertEquals("11 files", shots.countLine)
        assertEquals("1 file", AttachmentFolder("one", files = listOf(
            AttachmentFolderFile("a", "a.txt", "text/plain", 1))).countLine)
    }

    @Test fun anExpiredPictureLeavesTheGridForTheRows() {
        val folder = shots.copy(files = shots.files.map {
            if (it.id == "p3") it.copy(expiredAt = "2026-12-01T00:00:00Z") else it })
        assertEquals(9, folder.pictures.size)
        assertEquals(listOf("p3", "log"), folder.others.map { it.id })
    }

    @Test fun svgAndPdfAreRowsNotPictures() {
        assertFalse(AttachmentFolder.isRasterImage("image/svg+xml"))
        assertFalse(AttachmentFolder.isRasterImage("application/pdf"))
        assertTrue(AttachmentFolder.isRasterImage("image/png"))
        assertTrue(AttachmentFolder.isRasterImage("IMAGE/JPEG"))
        assertTrue(AttachmentFolder.isRasterImage("image/webp; charset=binary"))
    }

    @Test fun eightPicturesThenShowAll() {
        assertEquals(8, shots.shownPictures(all = false).size)
        assertEquals("p7", shots.shownPictures(all = false).last().id)
        assertEquals(10, shots.shownPictures(all = true).size)
        assertEquals("Show all 10 pictures", shots.showAllLine)
        val few = AttachmentFolder("few", files = listOf(picture("a")))
        assertNull(few.showAllLine)
        assertEquals(1, few.shownPictures(all = false).size)
    }

    @Test fun theTitleIsTheLinksOwnWordsFirst() {
        assertEquals("Before/after screenshots", shots.title("Before/after screenshots"))
        assertEquals("before vs after", shots.title(null))
        assertEquals("before vs after", shots.title("  "))
        assertEquals("shots.zip", AttachmentFolder("b", name = "shots.zip").title(null))
        assertEquals("Folder", AttachmentFolder("b").title(null))
    }
}
