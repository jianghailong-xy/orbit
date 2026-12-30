package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import java.io.File
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** The pull request states and the workspace setting, from the read models the web captured from a real apiserver
 * (`src/web/src/lib/landingBoardServerViews.json`); no payload here is hand-written. */
class LandingPullRequestTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .firstOrNull { File(it, "src/web/src/lib/landingBoardServerViews.json").isFile } ?: error("Missing the captured read models")
    private val views = Json.parseToJsonElement(File(root, "src/web/src/lib/landingBoardServerViews.json").readText()).jsonObject
    private fun pr(key: String) = views.obj("landing")!!.obj(key)!!.obj("pullRequest")!!
    private fun card(key: String) = LandingPullRequest.card(pr(key), "main")

    @Test fun openedWithChecksRunning() {
        val m = card("a")
        assertEquals(listOf(PullRequestStage.OPENED, "Pull request open", "2 of 6"), listOf(m.stage, m.head, m.right))
        assertEquals("main requires a pull request. Waiting for the required checks.", m.detail)
        assertEquals(List(2) { PullRequestSegment.PASSED } + List(4) { PullRequestSegment.PENDING }, m.segments)
    }

    @Test fun waitingForReview() {
        val m = card("b")
        assertEquals(listOf(PullRequestStage.WAITING_FOR_REVIEW, "Waiting for review", "6 of 6 ✓"), listOf(m.stage, m.head, m.right))
        assertEquals(listOf("Review on GitHub ↗"), m.actions.map { it.label })
    }

    @Test fun aRequiredCheckFailed() {
        val m = card("c")
        assertEquals("Check failed: PostgreSQL specs", m.head)
        assertEquals(PullRequestSegment.FAILED, m.segments.last())
        assertEquals(listOf("View log ↗", "View on GitHub ↗"), m.actions.map { it.label })
    }

    @Test fun mainMoved() = assertEquals("Catching up with main", card("d").head)

    @Test fun merged() {
        val m = card("e")
        assertTrue(m.head, Regex("^Landed by pull request #\\d+$").matches(m.head))
        assertTrue(m.detail, Regex("^Merged into main · [0-9a-f]{7}$").matches(m.detail))
        assertEquals(PullRequestTone.GREEN, m.tone)
    }

    @Test fun pushRefusedFellBackToAPullRequest() {
        val m = card("f")
        assertEquals(listOf("Opened a pull request instead", "Push refused"), listOf(m.head, m.right))
        assertTrue(m.detail.contains("Changes must be made through a pull request."))
        assertEquals(PullRequestWords.SETTINGS, m.actions.last().label)
        assertNull(m.actions.last().href)
    }

    @Test fun closedOnGitHub() = assertEquals("Pull request closed", card("closed").head)

    @Test fun theTipShowsOnlyWhileWaitingForReviewAndNotOnPushAsMe() {
        assertTrue(LandingPullRequest.showsTip(card("b"), "PULL_REQUEST", hidden = false))
        assertTrue(LandingPullRequest.showsTip(card("b"), null, hidden = false))
        assertFalse(LandingPullRequest.showsTip(card("b"), "PUSH_AS_ME", hidden = false))
        assertFalse(LandingPullRequest.showsTip(card("b"), "PULL_REQUEST", hidden = true))
        for (key in listOf("a", "c", "d", "e", "f", "closed")) assertFalse(key, LandingPullRequest.showsTip(card(key), null, hidden = false))
    }

    @Test fun everyLandingCardCarriesTheBlock() {
        for (key in listOf("a", "b", "d", "f")) {
            val inFlight = views.obj("integration")!!.obj(key)!!.obj("inFlight")!!
            assertEquals(key, pr(key).number("number"), LandingPullRequest.of(inFlight)?.number("number"))
        }
    }

    @Test fun repoSlug() {
        assertEquals("owner/repo", WorkspaceLandingWords.repoSlug("https://github.com/owner/repo.git"))
        assertEquals("owner/repo", WorkspaceLandingWords.repoSlug("git@github.com:owner/repo"))
        assertNull(WorkspaceLandingWords.repoSlug(null))
    }

    @Test fun wordsMatchTheWeb() {
        // The setting's words, the card's links and its tip are catalog keys, the web's and this file's alike.
        val webSetting = File(root, "src/web/src/components/settings/WorkspaceLandingSetting.tsx").readText()
        val webCard = File(root, "src/web/src/components/LandingPullRequest.tsx").readText()
        val kotlin = File(root, "src/android/core/src/main/kotlin/io/orbitd/android/core/cards/LandingPullRequest.kt").readText()
        val setting = Regex("""(?m)^  ([A-Z_]+): t\('projects\.(\w+)'\),""").findAll(webSetting).associate { it.groupValues[1] to it.groupValues[2] }
        assertEquals("A missing counterpart must fail", listOf("CONNECT", "CONNECT_AGAIN", "DEFAULT", "LEAD", "NOT_CONNECTED", "NOT_GITHUB", "PULL_REQUEST",
            "PULL_REQUEST_BODY", "PUSH_AS_ME", "PUSH_AS_ME_BODY", "REFUSED", "REVIEW", "SECTION"), setting.keys.sorted())
        val settingWords = kotlin.substringAfter("class WorkspaceLandingText(", "")
        setting.forEach { (field, key) ->
            assertTrue("WorkspaceLandingText does not draw $field from Projects.$key", settingWords.contains("val $field get() = l10n.t(Projects.$key)"))
        }
        assertEquals("Review on GitHub ↗", WorkspaceLandingWords.REVIEW)
        val tipBody = webCard.substringAfter("export const pullRequestWords", "").substringBefore("});", "")
        val tip = Regex("""([A-Z_]+): t\('projects\.(\w+)'\)""").findAll(tipBody).associate { it.groupValues[1] to it.groupValues[2] }
        assertEquals("A missing counterpart must fail", listOf("DISMISS", "LOG", "REVIEW", "SETTINGS", "TIP", "TIP_LINK", "VIEW"), tip.keys.sorted())
        tip.forEach { (field, key) ->
            assertTrue("LandingPullRequest.kt does not draw $field from Projects.$key", kotlin.contains("val $field get() = l10n.t(Projects.$key)"))
        }
        listOf("landingPrCount", "landingPrLandedBy", "landingPrMergedInto", "landingPrClosed", "landingPrClosedDetail", "landingPrCheckFailed",
            "landingPrCheckFailedDetail", "landingPrFellBack", "landingPrPushRefused", "landingPrFellBackDetail", "landingPrCatchingUp",
            "landingPrCatchingUpDetail", "landingPrWaiting", "landingPrWaitingDetail", "landingPrOpened", "landingPrOpenedDetail").forEach {
            assertTrue("LandingPullRequest.tsx no longer says projects.$it", webCard.contains("'projects.$it'"))
            assertTrue("LandingPullRequest.kt no longer says Projects.$it", kotlin.contains("Projects.$it"))
        }
        assertEquals("View on GitHub ↗", PullRequestWords.VIEW)
        assertEquals("Faster next time: with Push as me, landings go straight to main when you may push there, without waiting for a pull request.",
            PullRequestWords.TIP)
        assertTrue(File(root, "src/web/src/lib/landingSession.ts").readText().contains("WAITING_FOR_GITHUB: t('projects.landingPageWaitingForGithub')"))
        assertTrue(kotlin.contains("val WAITING_FOR_GITHUB get() = l10n.t(Projects.landingPageWaitingForGithub)"))
        assertEquals("Waiting for GitHub", PullRequestWords.WAITING_FOR_GITHUB)
    }

    @Test fun theCardAndTheSettingReadInChinese() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val opened = LandingPullRequest.card(pr("a"), "main", zh)
        assertEquals(zh.t(Projects.landingPrOpened), opened.head)
        assertEquals(zh.t(Projects.landingPrCount, mapOf("passed" to 2, "required" to 6)), opened.right)
        assertEquals(zh.t(Projects.landingPrOpenedDetail, mapOf("main" to "main")), opened.detail)
        assertNotEquals(card("a").head, opened.head)
        assertNotEquals(card("a").detail, opened.detail)
        val failed = LandingPullRequest.card(pr("c"), "main", zh)
        assertEquals(zh.t(Projects.landingPrCheckFailed, mapOf("check" to "PostgreSQL specs")), failed.head)
        assertEquals(listOf(zh.t(Projects.landingPrLog), zh.t(Projects.landingPrView)), failed.actions.map { it.label })
        val fellBack = LandingPullRequest.card(pr("f"), "main", zh)
        assertEquals(zh.t(Projects.landingPrPushRefused), fellBack.right)
        assertEquals(PullRequestText(zh).SETTINGS, fellBack.actions.last().label)
        assertNotEquals(PullRequestWords.SETTINGS, PullRequestText(zh).SETTINGS)
        assertNotEquals(PullRequestWords.TIP, PullRequestText(zh).TIP)
        val setting = WorkspaceLandingText(zh)
        assertEquals(zh.t(Projects.landingWorkspaceLead), setting.LEAD)
        assertNotEquals(WorkspaceLandingWords.LEAD, setting.LEAD)
        assertNotEquals(WorkspaceLandingWords.PUSH_AS_ME_BODY, setting.PUSH_AS_ME_BODY)
        assertEquals(zh.t(Projects.landingWorkspacePermissions, mapOf("account" to "owner")), setting.permissionsText("owner"))
        assertEquals(zh.t(Projects.landingWorkspaceRefusalOnRepo, mapOf("branch" to "main", "repo" to "owner/repo", "message" to "GH006")),
            setting.refusalText("main", "owner/repo", "GH006"))
        assertNotEquals(WorkspaceLandingWords.refusalText("main", null, "GH006"), setting.refusalText("main", null, "GH006"))
    }

    @Test fun theNoticesReadTheServersFacts() {
        val landing = views.obj("workspaceLanding")!!
        val pending = landing.obj("permissionsPending")!!.obj("permissionsPending")!!
        assertEquals("Landing through pull requests starts once owner accepts Orbit's updated GitHub permissions.",
            WorkspaceLandingWords.permissionsText(pending.text("account")!!))
        val refusal = landing.obj("refused")!!.obj("lastRefusal")!!
        assertTrue(WorkspaceLandingWords.refusalText(refusal.text("branch")!!, "owner/repo", refusal.text("message")!!)
            .startsWith("GitHub refused your last push to main on owner/repo: “GH006"))
    }
}
