package io.orbitd.android.wiki

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Wiki
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneOffset

class WikiL10nTest {
    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    @Test
    fun coreWikiCopyRendersFromSharedCatalogInEnAndZhHans() {
        assertEquals(en.t(Wiki.reviewTitle), WikiCopy.reviewTitle(en))
        assertEquals(zh.t(Wiki.reviewTitle), WikiCopy.reviewTitle(zh))
        assertNotEquals(WikiCopy.reviewTitle(en), WikiCopy.reviewTitle(zh))

        assertEquals(zh.t(Wiki.activity), WikiCopy.activity(zh))
        assertEquals(zh.t(Wiki.manageSpaces), WikiCopy.manageSpaces(zh))
        assertNotEquals(WikiCopy.proposalsToReview(3, en), WikiCopy.proposalsToReview(3, zh))
        assertNotEquals(WikiCopy.waitingOnYou(2, en), WikiCopy.waitingOnYou(2, zh))
        assertNotEquals(WikiCopy.trustLabel("confirmed", en), WikiCopy.trustLabel("confirmed", zh))
        assertNotEquals(WikiCopy.kindLabel("principle", en), WikiCopy.kindLabel("principle", zh))
    }

    @Test
    fun modeHealthArticleDocPlanRunsStartAndRepoCardRenderInZhHans() {
        assertEquals(zh.t(Wiki.settingsTitle), WikiModeCopy.settingsTitle(zh))
        assertNotEquals(WikiModeCopy.modeLabel("automatic", en), WikiModeCopy.modeLabel("automatic", zh))
        assertNotEquals(WikiModeCopy.trashBody(5, 2, en), WikiModeCopy.trashBody(5, 2, zh))

        assertEquals(zh.t(Wiki.maintenanceOff), WikiHealthCopy.maintenanceOff(zh))
        assertNotEquals(WikiHealthCopy.toCatchUp(4, en), WikiHealthCopy.toCatchUp(4, zh))

        assertEquals(zh.t(Wiki.browse), WikiArticleCopy.browse(zh))
        assertNotEquals(WikiArticleCopy.entriesCited(3, en), WikiArticleCopy.entriesCited(3, zh))

        assertEquals(zh.t(Wiki.docNeedsReview), WikiDocCopy.needsReview(zh))
        assertNotEquals(WikiDocCopy.docsWritten(10, 4, en), WikiDocCopy.docsWritten(10, 4, zh))

        assertEquals(zh.t(Wiki.planDraft), WikiPlanCopy.draft(zh))
        assertNotEquals(WikiPlanCopy.confirm(en), WikiPlanCopy.confirm(zh))
        assertEquals(zh.t(Wiki.planMoveUp), WikiPlanCopy.moveUp(zh))

        assertEquals(zh.t(Wiki.runsTitle), WikiRunsCopy.runs(zh))
        assertNotEquals(WikiRunsCopy.kind("maintain", en), WikiRunsCopy.kind("maintain", zh))
        assertNotEquals(WikiRunsLogic.duration(72.0, en), WikiRunsLogic.duration(72.0, zh))

        assertEquals(zh.t(Wiki.startTitle), WikiStartCopy.title(zh))
        assertNotEquals(WikiStartCopy.firstTitle(en), WikiStartCopy.firstTitle(zh))

        assertEquals(zh.t(Wiki.checkAndRun), WikiRepoCardCopy.checkAndRun(zh))
        assertNotEquals(WikiRepoCardCopy.runNow(en), WikiRepoCardCopy.runNow(zh))
    }

    @Test
    fun relativeTimeAndDatesFollowLanguage() {
        val now = Instant.parse("2026-11-07T12:00:00Z")
        val twoHoursAgo = "2026-11-07T10:00:00Z"
        assertEquals("2h ago", WikiHealthLogic.ago(twoHoursAgo, now, en))
        assertNotEquals("2h ago", WikiHealthLogic.ago(twoHoursAgo, now, zh))
        assertTrue(WikiHealthLogic.ago(twoHoursAgo, now, zh).isNotEmpty())
        assertEquals("Nov 7, 2026", WikiModeLogic.monthDayYear(twoHoursAgo, ZoneOffset.UTC, en))
        assertNotEquals("Nov 7, 2026", WikiModeLogic.monthDayYear(twoHoursAgo, ZoneOffset.UTC, zh))
        assertNotEquals(WikiDate.relative(twoHoursAgo, now, ZoneOffset.UTC, en), WikiDate.relative(twoHoursAgo, now, ZoneOffset.UTC, zh))
    }
}
