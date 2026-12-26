package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Every word an evidence card shares with the other clients is the catalog key the web's `src/web/src/lib/evidenceFiles.ts` and
 * `EvidenceFiles.tsx` read. Kotlin cannot import them, so this reads them as text: each EvidenceFiles word must be a `'projects.…'` key
 * the web reads, and must say that key's English and Simplified Chinese. The sentences the web joins out of parts are joined the same
 * way. What may be drawn inline is held to the web's `userFile.ts` list, without its one type that is no picture.
 * A missing file or counterpart is a failure, never a skip.
 */
class EvidenceFilesCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .firstOrNull { File(it, WORDS).isFile } ?: throw AssertionError("$WORDS was not found above ${System.getProperty("user.dir")}")
    private fun source(relative: String) = File(root, relative).also { assertTrue("$relative is missing", it.isFile) }.readText()
    /** Where a declaration wraps is a formatting decision; the words are the contract. */
    private val words by lazy { (source(WORDS) + "\n" + source(VIEWS)).replace(Regex("\\s+"), " ") }
    private fun assertSays(literal: String) = assertTrue("$WORDS no longer says $literal", words.contains(literal))
    private val english = OrbitL10n(UiLanguage.EN)
    private val chinese = OrbitL10n(UiLanguage.ZH_HANS)
    private val zh = EvidenceFileWords(chinese)

    @Test fun everyWordIsTheWebsKey() {
        mapOf<String, (EvidenceFileWords) -> String>(
            Projects.evidenceFilesHeading to { it.heading },
            Projects.evidenceFilesTitle to { it.title },
            Projects.evidenceFilesExpiredMark to { it.expiredHeading },
            Projects.evidenceFileExpired to { it.expired },
            Projects.evidenceFilesNoFolder to { it.noFolder },
            Projects.evidenceFileDownload to { it.download },
            Projects.evidenceFilesShowMore to { it.showMore },
            Projects.evidenceFileDownloadFailed to { it.downloadFailed },
            Projects.evidenceReading to { it.loading },
            Projects.evidenceFilesUnread to { it.unread },
            Projects.evidenceFilePin to { it.pin },
            Projects.evidenceFileUnpin to { it.unpin },
            Projects.evidenceFilePinned to { it.pinned },
            Projects.evidenceFilePinFailed to { it.pinFailed },
            Projects.evidenceFileUnpinFailed to { it.unpinFailed },
            Projects.evidenceReportFailed to { it.reportFailed },
            Projects.evidenceReportSkipped to { it.reportSkipped },
        ).forEach { (key, word) ->
            assertSays("'$key'")
            assertEquals(key, english.t(key), word(EvidenceFiles))
            assertEquals(key, chinese.t(key), word(zh))
            assertNotEquals("$key has no Chinese", word(EvidenceFiles), word(zh))
        }
        assertSays("export const EVIDENCE_FILES_SHOWN = ${EvidenceFiles.shown};")
        assertSays("export const EVIDENCE_REPORT_NAMES_SHOWN = ${EvidenceFiles.reportNamesShown};")
        // The phone's own: a share sheet and a viewer that closes with Done. Keys of their own, in both languages.
        mapOf<String, (EvidenceFileWords) -> String>(
            Projects.evidenceFileShare to { it.share }, Projects.evidenceFileSaveOrShare to { it.saveOrShare },
            Projects.evidenceFileSaved to { it.saved }, Projects.evidenceFileShareFailed to { it.shareFailed }, Common.done to { it.done },
        ).forEach { (key, word) -> assertEquals(english.t(key), word(EvidenceFiles)); assertEquals(chinese.t(key), word(zh)) }
    }

    @Test fun everyTemplateIsTheWebsKey() {
        assertSays("export const evidenceFilesMore = (rest: number): string => `+\${rest}`;")
        assertEquals("+7", EvidenceFiles.more(7))
        assertSays("t('projects.evidenceMore', { count: String(rest) })")
        assertEquals("7 more", EvidenceFiles.reportNamesMore(7))
        assertEquals(chinese.t(Projects.evidenceMore, mapOf("count" to "7")), zh.reportNamesMore(7))
        assertSays("t('projects.evidenceFilePosition', { position: String(position), total: String(total) })")
        assertEquals("7 of 8", EvidenceFiles.position(7, 8))
        assertEquals(chinese.t(Projects.evidenceFilePosition, mapOf("position" to "7", "total" to "8")), zh.position(7, 8))
        assertSays("t('projects.evidenceFilesShowing', { shown: String(shown), total: String(total) })")
        assertEquals("Showing 7 of 8 files", EvidenceFiles.showing(7, 8))
        assertEquals(chinese.t(Projects.evidenceFilesShowing, mapOf("shown" to "7", "total" to "8")), zh.showing(7, 8))
        assertSays("t('projects.evidenceRevision', { revision })")
        assertEquals("Revision 2", EvidenceFiles.revisionLine("2"))
        assertEquals(chinese.t(Projects.evidenceRevision, mapOf("revision" to "2")), zh.revisionLine("2"))
        assertSays("t('projects.evidenceFileDownloadName', { name })")
        assertEquals("Download report.html", EvidenceFiles.downloadName("report.html"))
        assertEquals(chinese.t(Projects.evidenceFileDownloadName, mapOf("name" to "report.html")), zh.downloadName("report.html"))
        val report = EvidenceTestReport("playwright", 0, 7, 8, 9)
        assertSays("t('projects.evidenceReportCounts', { passed: String(report.passed), failed: String(report.failed), skipped: String(report.skipped), })")
        assertEquals("7 passed · 8 failed · 9 skipped", EvidenceFiles.reportCounts(report))
        assertEquals(chinese.t(Projects.evidenceReportCounts, mapOf("passed" to "7", "failed" to "8", "skipped" to "9")), zh.reportCounts(report))
        assertSays("t('projects.evidenceReportTitle', { format: evidenceReportFormat(report) })")
        assertEquals("Playwright report", EvidenceFiles.reportTitle(report))
        assertEquals(chinese.t(Projects.evidenceReportTitle, mapOf("format" to "Playwright")), zh.reportTitle(report))
        assertEquals("Failed · 2", EvidenceFiles.reportList(EvidenceFiles.reportFailed, 2))
        assertSays("export const evidenceReportList = (word: string, count: number): string => `\${word} · \${count}`;")
        val now = java.time.Instant.parse("2026-11-03T00:00:00Z")
        assertSays("t('projects.evidenceFileExpires', { date: evidenceExpiryDate(at, now, language) })")
        assertEquals("Expires Nov 17", EvidenceFiles.expires("2026-11-17T06:00:00Z", now, java.time.ZoneOffset.UTC))
        val chineseDate = zh.expiryDate("2026-11-17T06:00:00Z", now, java.time.ZoneOffset.UTC)!!
        assertFalse("a Chinese date is not the English one", chineseDate.contains("Nov"))
        assertEquals(chinese.t(Projects.evidenceFileExpires, mapOf("date" to chineseDate)), zh.expires("2026-11-17T06:00:00Z", now, java.time.ZoneOffset.UTC))
        assertSays("t('projects.evidenceFileExpiredOn', { date: evidenceExpiryDate(at, now, language) })")
        assertEquals("Expired Sep 14", EvidenceFiles.expiredLine("2026-09-14T06:00:00Z", now, java.time.ZoneOffset.UTC))
        assertEquals("Expired", EvidenceFiles.expiredLine(null))
        assertEquals(chinese.t(Projects.evidenceFileExpired), zh.expiredLine(null))
    }

    /** The lines the web composes, each beside what Kotlin composes for the same values. */
    @Test fun theLinesAreJoinedAsTheWebJoinsThem() {
        val list = EvidenceFileList("2026-11-02T06:41:00.000Z", 9, 1_887_437, listOf(EvidenceFile("f")))
        assertSays("[t('projects.evidenceFilesHeading'), list.fileCount, ...listSize(list)].join(' · ')")
        assertEquals("FILES · 9 · 1.8 MB", EvidenceFiles.headline(list))
        assertEquals("${chinese.t(Projects.evidenceFilesHeading)} · 9 · 1.8 MB", zh.headline(list))
        assertSays("[t('projects.evidenceFilesCount', { count: list.fileCount }), ...listSize(list)].join(' · ')")
        assertEquals("9 files · 1.8 MB", EvidenceFiles.count(list))
        assertEquals("1 file · 1.8 MB", EvidenceFiles.count(list.copy(fileCount = 1)))
        assertEquals("${chinese.t(Projects.evidenceFilesCount, mapOf("count" to 9))} · 1.8 MB", zh.count(list))
        assertSays("`\${size.width} × \${size.height}`")
        assertSays("`sha256 \${file.sha256.slice(0, 8)}`")
        assertEquals("780 × 1688 · sha256 3f9a1c07", EvidenceFiles.facts(EvidenceFile("f", sha256 = "3f9a1c07aabb"), 780, 1688))
        assertSays("t('projects.evidenceFilesExpiredMark')")
        assertSays("t('projects.evidenceFilesExpiredOnMark', { date: evidenceExpiryDate(last, now, language).toUpperCase() })")
        assertEquals("FILES · 1 · EXPIRED", EvidenceFiles.headline(EvidenceFileList("", 1, 0, listOf(EvidenceFile("f", gone = true)))))
        assertSays("playwright: 'Playwright', junit: 'JUnit'")
        assertEquals("JUnit", EvidenceFiles.reportFormat(EvidenceTestReport("junit")))
        assertSays("dot > 0 ? name.slice(dot + 1).toUpperCase() : t('projects.evidenceFileKindFile')")
        assertEquals("FILE", EvidenceFiles.kind(EvidenceFile("f", "Makefile")))
        assertEquals(chinese.t(Projects.evidenceFileKindFile), zh.kind(EvidenceFile("f", "Makefile")))
        assertEquals("HTML", zh.kind(EvidenceFile("f", "report.html")))
    }

    @Test fun whatMayBeDrawnIsTheWebsListWithoutItsOneTypeThatIsNoPicture() {
        val list = Regex("OPENS_IN_BROWSER = new Set\\(\\[([^\\]]*)]").find(source(USER_FILE))?.groupValues?.get(1)
            ?: throw AssertionError("$USER_FILE no longer declares OPENS_IN_BROWSER")
        val web = Regex("'([^']+)'").findAll(list).map { it.groupValues[1] }.toSet()
        assertEquals(web.filter { it.startsWith("image/") }.toSet(), EvidenceFiles.rasterImages)
        assertEquals(setOf("application/pdf"), web - EvidenceFiles.rasterImages)
        assertFalse("image/svg+xml" in EvidenceFiles.rasterImages)
    }

    private companion object {
        const val WORDS = "src/web/src/lib/evidenceFiles.ts"
        const val USER_FILE = "src/web/src/lib/userFile.ts"
        const val VIEWS = "src/web/src/components/EvidenceFiles.tsx"
    }
}
