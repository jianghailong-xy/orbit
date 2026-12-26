package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull

// The landing's pull request states and the workspace's landing setting (docs/mocks/protected-branch-landing, owner 2026-11-23;
// design §11.2), the web's `LandingPullRequest.tsx` and `WorkspaceLandingSetting.tsx` word for word. Read from the `pullRequest` block
// the landing read models carry and the `landing` block of `GET /workspaces/:id`; nothing is guessed from other fields.

enum class PullRequestStage { OPENED, WAITING_FOR_REVIEW, CHECK_FAILED, CATCHING_UP, MERGED, CLOSED, FELL_BACK }

enum class PullRequestTone { BLUE, GREEN, RED, AMBER }

enum class PullRequestSegment { PASSED, FAILED, PENDING }

/** One link under the card: [href] is a GitHub URL, or null for "Landing settings", which opens the workspace's own page. */
data class PullRequestAction(val label: String, val href: String?)

data class PullRequestCardModel(
    val stage: PullRequestStage,
    val head: String,
    /** "2 of 6", "6 of 6 ✓", or null when the card keeps nothing at the right. */
    val right: String?,
    val detail: String,
    val tone: PullRequestTone,
    /** One segment per required check. */
    val segments: List<PullRequestSegment>,
    val actions: List<PullRequestAction>,
)

/** The card's links and tip ([PullRequestText] in the reader's language, [PullRequestWords] in English; web `pullRequestWords`). */
open class PullRequestText(val l10n: OrbitL10n) {
    val VIEW get() = l10n.t(Projects.landingPrView)
    val REVIEW get() = l10n.t(Projects.landingPrReview)
    val LOG get() = l10n.t(Projects.landingPrLog)
    val SETTINGS get() = l10n.t(Projects.landingPrSettings)
    val TIP get() = l10n.t(Projects.landingPrTip)
    val TIP_LINK get() = l10n.t(Projects.landingPrTipLink)
    val DISMISS get() = l10n.t(Projects.landingPrDismiss)
    val OPEN_SESSION get() = l10n.t(Projects.landingFixOpenSessionLink)
    /** An attempt held on its pull request: it stopped nothing, it waits for GitHub (design §4.2). */
    val WAITING_FOR_GITHUB get() = l10n.t(Projects.landingPageWaitingForGithub)
}

object PullRequestWords : PullRequestText(OrbitL10n(UiLanguage.EN))

object LandingPullRequest {
    /** The pull request block a read model carries, or null when it carries none. */
    fun of(owner: JsonObject?): JsonObject? = owner?.obj("pullRequest")

    fun card(pr: JsonObject, main: String, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): PullRequestCardModel {
        val words = PullRequestText(l10n)
        fun t(key: String, vararg args: Pair<String, Any>) = l10n.t(key, mapOf(*args))
        val number = (pr["number"] as? JsonPrimitive)?.intOrNull?.let { "#$it" }.orEmpty()
        val url = pr.text("url")?.takeIf { it.isNotEmpty() }
        val view = url?.let { listOf(PullRequestAction(words.VIEW, it)) }.orEmpty()
        val checks = pr.obj("checks")
        val passed = checks?.number("passed") ?: 0
        val required = checks?.number("required") ?: 0
        val failed = checks?.objects("failed").orEmpty()
        val segments = List(maxOf(required, 0)) { i ->
            if (i < passed) PullRequestSegment.PASSED else if (i < passed + failed.size) PullRequestSegment.FAILED else PullRequestSegment.PENDING
        }
        val count = t(Projects.landingPrCount, "passed" to passed, "required" to required)
        val state = pr.text("state")
        val condition = pr.text("condition")
        val refusal = pr.obj("refusal")

        if (state == "MERGED") {
            val sha = pr.text("mergedSha")?.takeIf { it.isNotEmpty() }?.take(7)
            return PullRequestCardModel(PullRequestStage.MERGED, t(Projects.landingPrLandedBy, "number" to number).trim(), null,
                "${t(Projects.landingPrMergedInto, "main" to main)}${if (sha != null) " · $sha" else ""}", PullRequestTone.GREEN, segments, view)
        }
        if (state == "CLOSED") {
            return PullRequestCardModel(PullRequestStage.CLOSED, t(Projects.landingPrClosed), null,
                t(Projects.landingPrClosedDetail, "number" to number).replace("  ", " "), PullRequestTone.RED, segments, view)
        }
        if (condition == "CHECK_FAILED" && failed.isNotEmpty()) {
            val first = failed.first()
            return PullRequestCardModel(PullRequestStage.CHECK_FAILED, t(Projects.landingPrCheckFailed, "check" to first.text("name").orEmpty()), null,
                t(Projects.landingPrCheckFailedDetail), PullRequestTone.RED, segments,
                listOfNotNull(first.text("url")?.takeIf { it.isNotEmpty() }?.let { PullRequestAction(words.LOG, it) }) + view)
        }
        if (refusal?.text("via") == "PUSH_AS_ME") {
            return PullRequestCardModel(PullRequestStage.FELL_BACK, t(Projects.landingPrFellBack), t(Projects.landingPrPushRefused),
                t(Projects.landingPrFellBackDetail, "main" to main, "message" to refusal.text("message").orEmpty(), "number" to number),
                PullRequestTone.AMBER, segments, view + PullRequestAction(words.SETTINGS, null))
        }
        if (condition == "BEHIND") {
            return PullRequestCardModel(PullRequestStage.CATCHING_UP, t(Projects.landingPrCatchingUp, "main" to main), count,
                t(Projects.landingPrCatchingUpDetail, "main" to main), PullRequestTone.BLUE, segments, view)
        }
        if (condition == "REVIEW_REQUIRED" || condition == "CHANGES_REQUESTED" || condition == "MERGEABLE") {
            return PullRequestCardModel(PullRequestStage.WAITING_FOR_REVIEW, t(Projects.landingPrWaiting), "$count ✓",
                t(Projects.landingPrWaitingDetail, "main" to main), PullRequestTone.BLUE, segments,
                url?.let { listOf(PullRequestAction(words.REVIEW, it)) }.orEmpty())
        }
        return PullRequestCardModel(PullRequestStage.OPENED, t(Projects.landingPrOpened), count,
            t(Projects.landingPrOpenedDetail, "main" to main), PullRequestTone.BLUE, segments, view)
    }

    /** The Faster tip: on the waiting-for-review card only, and not once the workspace is on Push as me. */
    fun showsTip(model: PullRequestCardModel, workspaceMode: String?, hidden: Boolean): Boolean =
        model.stage == PullRequestStage.WAITING_FOR_REVIEW && !hidden && workspaceMode != "PUSH_AS_ME"
}

/** The workspace's landing setting: a "Landing" section with both choices visible (option A). [WorkspaceLandingText] in the reader's
 * language, [WorkspaceLandingWords] in English — the web's `LANDING_WORDS` in `WorkspaceLandingSetting.tsx`. */
open class WorkspaceLandingText(val l10n: OrbitL10n) {
    val SECTION get() = l10n.t(Projects.landingWorkspaceSection)
    val LEAD get() = l10n.t(Projects.landingWorkspaceLead)
    val PULL_REQUEST get() = l10n.t(Projects.landingWorkspacePullRequest)
    val PULL_REQUEST_BODY get() = l10n.t(Projects.landingWorkspacePullRequestBody)
    val PUSH_AS_ME get() = l10n.t(Projects.landingSettingsTransportPushAsMe)
    val PUSH_AS_ME_BODY get() = l10n.t(Projects.landingWorkspacePushAsMeBody)
    val DEFAULT get() = l10n.t(Projects.landingWorkspaceDefault)
    val NOT_CONNECTED get() = l10n.t(Projects.landingWorkspaceNotConnected)
    val CONNECT get() = l10n.t(Projects.landingWorkspaceConnect)
    val NOT_GITHUB get() = l10n.t(Projects.landingWorkspaceNotGithub)
    val REFUSED get() = l10n.t(Projects.landingWorkspaceRefused)
    val CONNECT_AGAIN get() = l10n.t(Projects.landingWorkspaceConnectAgain)
    val REVIEW get() = l10n.t(Projects.landingPrReview)

    fun permissionsText(account: String) = l10n.t(Projects.landingWorkspacePermissions, mapOf("account" to account))

    fun refusalText(branch: String, repo: String?, message: String) =
        if (repo != null) l10n.t(Projects.landingWorkspaceRefusalOnRepo, mapOf("branch" to branch, "repo" to repo, "message" to message))
        else l10n.t(Projects.landingWorkspaceRefusal, mapOf("branch" to branch, "message" to message))
}

object WorkspaceLandingWords : WorkspaceLandingText(OrbitL10n(UiLanguage.EN)) {
    /** `owner/repo` of a GitHub URL, for the refusal notice. */
    fun repoSlug(url: String?): String? =
        Regex("github\\.com[/:]([^/]+/[^/.]+?)(?:\\.git)?/?$").find(url.orEmpty())?.groupValues?.get(1)
}
