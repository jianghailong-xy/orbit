package io.orbitd.android.attachments

import io.orbitd.android.core.attachments.MonospaceLineIndex
import io.orbitd.android.core.cards.EvidenceFiles
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

/** The viewers' own words: in English what the core helpers say, in Simplified Chinese the catalog's. */
class AttachmentWordsTest {
    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    @Test fun theLineLabelsKeepTheirEnglishAndAreTranslated() {
        for (count in listOf(0, 1, 678, 1_234)) {
            assertEquals(MonospaceLineIndex.headerLabel(count, null, false), headerLabel(count, null, en))
            assertEquals(MonospaceLineIndex.headerLabel(count, 248, true), headerLabel(count, 248, en))
            assertEquals(MonospaceLineIndex.scrubHUDLabel(248, count), scrubHUDLabel(248, count, en))
            assertNotEquals(headerLabel(count, null, en), headerLabel(count, null, zh))
            assertNotEquals(scrubHUDLabel(248, count, en), scrubHUDLabel(248, count, zh))
        }
    }

    @Test fun anExpiredPictureKeepsItsEnglishAndIsTranslated() {
        for (at in listOf(null, "not a time", "2025-12-02T10:00:00Z")) {
            assertEquals(EvidenceFiles.expiredLine(at), expiredLine(at, en))
            assertNotEquals(expiredLine(at, en), expiredLine(at, zh))
        }
    }
}
